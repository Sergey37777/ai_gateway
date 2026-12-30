"""Облачные модели (этап 13): ключ, предел трат, набор моделей и запросы к ним."""

import asyncio
import contextlib
import time
from collections.abc import AsyncIterator, Callable, Iterable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Protocol

from loguru import logger
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.openrouter import CloudOffer, OpenRouterClient
from ai_gateway.db.models import CloudModelRow
from ai_gateway.db.session import session_scope
from ai_gateway.errors import GatewayError, model_exists
from ai_gateway.private_file import write_private
from ai_gateway.reasoning import ReasoningEffort, parse_effort
from ai_gateway.registry import CloudSpec, ModelRegistry

_USAGE_TTL = 60.0
_OFFERS_TTL = 600.0
# подменяют модель, добавляют платные возможности или настройки со стороны
_DROPPED = ("models", "route", "plugins", "preset", "transforms")


@dataclass(frozen=True, slots=True)
class CloudModel:
    name: str
    model: str
    title: str
    context_length: int
    input_price: float
    output_price: float
    vision: bool
    # уровни рассуждений; None — неизвестны, () — выбирать нечего
    efforts: tuple[ReasoningEffort, ...] | None = None
    default_effort: ReasoningEffort | None = None

    @property
    def free(self) -> bool:
        return self.input_price == 0 and self.output_price == 0


class CloudModelStore(Protocol):
    """Хранилище облачных моделей; ошибки соединения с БД — 503 `database_unavailable`."""

    async def list(self) -> list[CloudModel]: ...
    async def add(self, model: CloudModel) -> None: ...
    async def set_reasoning(
        self,
        name: str,
        efforts: tuple[ReasoningEffort, ...] | None,
        default_effort: ReasoningEffort | None,
    ) -> None: ...
    async def delete(self, name: str) -> None: ...


def _efforts(values: Iterable[str] | None) -> tuple[ReasoningEffort, ...] | None:
    if values is None:
        return None
    return tuple(effort for effort in map(parse_effort, values) if effort is not None)


class SqlCloudModelStore:
    """`CloudModelStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def list(self) -> list[CloudModel]:
        async with self._session() as session:
            rows = await session.scalars(select(CloudModelRow).order_by(CloudModelRow.created_at))
            return [
                CloudModel(
                    name=row.name,
                    model=row.model,
                    title=row.title,
                    context_length=row.context_length,
                    input_price=row.input_price,
                    output_price=row.output_price,
                    vision=row.vision,
                    efforts=_efforts(row.efforts),
                    default_effort=parse_effort(row.default_effort),
                )
                for row in rows
            ]

    async def add(self, model: CloudModel) -> None:
        async with self._session() as session:
            session.add(CloudModelRow(**asdict(model)))

    async def set_reasoning(
        self,
        name: str,
        efforts: tuple[ReasoningEffort, ...] | None,
        default_effort: ReasoningEffort | None,
    ) -> None:
        async with self._session() as session:
            await session.execute(
                update(CloudModelRow)
                .where(CloudModelRow.name == name)
                .values(
                    efforts=None if efforts is None else list(efforts),
                    default_effort=default_effort,
                )
            )

    async def delete(self, name: str) -> None:
        async with self._session() as session:
            await session.execute(delete(CloudModelRow).where(CloudModelRow.name == name))


class CloudConfig(BaseModel):
    """Содержимое `secrets/cloud.json`."""

    api_key: str | None = None
    monthly_limit_usd: float = Field(default=10.0, ge=0)
    private: bool = True


class ConfigFile:
    """Файл с ключом: доступен только владельцу, запись атомарная."""

    def __init__(self, path: Path) -> None:
        self._path = path

    def load(self) -> CloudConfig:
        try:
            return CloudConfig.model_validate_json(self._path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return CloudConfig()
        except (OSError, ValidationError) as error:
            # текст ошибки валидации содержит значения полей — в лог только её тип
            logger.error("Не прочитан {}: {}", self._path, type(error).__name__)
            return CloudConfig()

    def save(self, config: CloudConfig) -> None:
        write_private(self._path, config.model_dump_json())


@dataclass(frozen=True, slots=True)
class CloudState:
    connected: bool
    key_hint: str | None
    key_from_env: bool
    monthly_limit_usd: float
    # None — OpenRouter не сообщил расход, причина в `error`
    spent_usd: float | None
    private: bool
    error: str | None


def not_connected() -> GatewayError:
    return GatewayError(409, "cloud_not_connected", "Ключ OpenRouter не задан")


def _cost(body: JsonObject) -> float | None:
    usage = body.get("usage")
    cost = usage.get("cost") if isinstance(usage, dict) else None
    return float(cost) if isinstance(cost, int | float) else None


class CloudService:
    def __init__(
        self,
        *,
        store: CloudModelStore,
        registry: ModelRegistry,
        file: ConfigFile,
        env_key: str | None = None,
        client: OpenRouterClient | None = None,
        clock: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._registry = registry
        self._file = file
        self._env_key = env_key or None
        self._config = file.load()
        self.client = client or OpenRouterClient(lambda: self.key)
        self._clock = clock
        self._now = now
        self._registered: set[str] = set()
        self._lock = asyncio.Lock()
        self._usage_lock = asyncio.Lock()
        self._forget_usage()
        self._offers: tuple[float, list[CloudOffer]] | None = None

    @property
    def key(self) -> str | None:
        return self._env_key or self._config.api_key

    # --- настройки -------------------------------------------------------------------------

    async def _save(self, config: CloudConfig) -> None:
        await asyncio.to_thread(self._file.save, config)
        self._config = config

    async def set_key(self, key: str) -> None:
        """Проверяет ключ в OpenRouter и сохраняет; неподходящий прежний не заменяет."""
        if self._env_key is not None:
            raise GatewayError(
                409, "invalid_state", "Ключ задан переменной AIGW_OPENROUTER_API_KEY"
            )
        usage = await self.client.month_usage(key)
        async with self._lock:
            await self._save(self._config.model_copy(update={"api_key": key}))
            self._forget_usage()
            self._remember_usage(usage)
            await self._sync()

    async def remove_key(self) -> None:
        if self._env_key is not None:
            raise GatewayError(
                409, "invalid_state", "Ключ задан переменной AIGW_OPENROUTER_API_KEY"
            )
        async with self._lock:
            await self._save(self._config.model_copy(update={"api_key": None}))
            self._forget_usage()
            await self._sync()

    async def configure(self, *, monthly_limit_usd: float | None, private: bool | None) -> None:
        update: dict[str, object] = {}
        if monthly_limit_usd is not None:
            update["monthly_limit_usd"] = monthly_limit_usd
        if private is not None:
            update["private"] = private
        async with self._lock:
            await self._save(self._config.model_copy(update=update))

    async def state(self) -> CloudState:
        spent: float | None = None
        error: str | None = None
        key = self.key
        if key is not None:
            try:
                spent = await self._spent()
            except GatewayError as failure:
                error = failure.message
        return CloudState(
            connected=key is not None,
            key_hint=None if key is None else key[-4:],
            key_from_env=self._env_key is not None,
            monthly_limit_usd=self._config.monthly_limit_usd,
            spent_usd=spent,
            private=self._config.private,
            error=error,
        )

    # --- расход ----------------------------------------------------------------------------

    def _forget_usage(self) -> None:
        self._usage = 0.0
        self._usage_month: tuple[int, int] | None = None
        self._usage_at: float | None = None

    def _month(self) -> tuple[int, int]:
        today = self._now()
        return today.year, today.month

    def _remember_usage(self, usage: float) -> None:
        month = self._month()
        # OpenRouter учитывает запрос с задержкой: уже известный расход не уменьшаем
        self._usage = max(usage, self._usage) if month == self._usage_month else usage
        self._usage_month = month
        self._usage_at = self._clock()

    async def _spent(self) -> float:
        async with self._usage_lock:
            at = self._usage_at
            fresh = at is not None and self._clock() - at < _USAGE_TTL
            if not fresh or self._usage_month != self._month():
                key = self.key
                if key is None:
                    raise not_connected()
                self._remember_usage(await self.client.month_usage(key))
            return self._usage

    def _record(self, cost: float | None) -> None:
        if cost is None:
            # ответ оборвался: точную сумму знает только OpenRouter
            self._usage_at = None
        else:
            self._usage += cost

    async def _ensure_allowed(self, spec: CloudSpec) -> None:
        if self.key is None:
            raise not_connected()
        if spec.free:
            return
        limit = self._config.monthly_limit_usd
        if await self._spent() >= limit:
            raise GatewayError(
                402,
                "spend_limit_exceeded",
                f"Достигнут месячный предел трат на облачные модели: {limit:g} $",
            )

    # --- модели ----------------------------------------------------------------------------

    async def restore(self) -> None:
        async with self._lock:
            await self._sync()

    async def _sync(self) -> None:
        """Реестр = сохранённые модели, если есть ключ; без ключа облачных моделей нет."""
        # сначала чтение: между снятием и возвратом имён ждать нельзя — запрос получил бы 404
        models = [] if self.key is None else await self._store.list()
        for name in self._registered:
            self._registry.remove_chat(name)
        self._registered.clear()
        for model in models:
            if self._registry.has(model.name):
                logger.warning("Облачная модель {}: имя занято локальной", model.name)
                continue
            self._registry.add_chat(
                CloudSpec(
                    name=model.name,
                    model=model.model,
                    context_length=model.context_length,
                    free=model.free,
                    efforts=model.efforts,
                    default_effort=model.default_effort,
                )
            )
            self._registered.add(model.name)

    async def models(self) -> list[CloudModel]:
        return await self._store.list()

    async def offers(self) -> list[CloudOffer]:
        if self._offers is None or self._clock() - self._offers[0] >= _OFFERS_TTL:
            offers = await self.client.offers()
            self._offers = (self._clock(), offers)
            await self._update_reasoning(offers)
            return offers
        return self._offers[1]

    async def refresh(self) -> None:
        """Уровни рассуждений добавленных моделей из каталога; сбой не мешает работе."""
        try:
            if self.key is not None and await self._store.list():
                await self.offers()
        except Exception as error:  # фоновая задача: её ошибка всплыла бы при остановке шлюза
            logger.warning("Уровни рассуждений облачных моделей не обновлены: {!r}", error)

    async def _update_reasoning(self, offers: list[CloudOffer]) -> None:
        found = {offer.id: (offer.efforts, offer.default_effort) for offer in offers}
        async with self._lock:
            changed = [
                (model.name, *found[model.model])
                for model in await self._store.list()
                if model.model in found
                and found[model.model] != (model.efforts, model.default_effort)
            ]
            for name, efforts, default_effort in changed:
                await self._store.set_reasoning(name, efforts, default_effort)
            if changed:
                await self._sync()

    async def add(self, model_id: str, name: str) -> CloudModel:
        if self.key is None:
            raise not_connected()
        offer = next((o for o in await self.offers() if o.id == model_id), None)
        if offer is None:
            raise GatewayError(
                404, "model_not_found", f"Модели '{model_id}' нет в OpenRouter", param="model"
            )
        async with self._lock:
            if self._registry.has(name) or name in {m.name for m in await self._store.list()}:
                raise model_exists(name)
            model = CloudModel(
                name=name,
                model=offer.id,
                title=offer.title,
                context_length=offer.context_length,
                input_price=offer.input_price,
                output_price=offer.output_price,
                vision=offer.vision,
                efforts=offer.efforts,
                default_effort=offer.default_effort,
            )
            await self._store.add(model)
            await self._sync()
        return model

    async def remove(self, name: str) -> None:
        async with self._lock:
            if name not in {m.name for m in await self._store.list()}:
                raise GatewayError(404, "model_not_found", f"Облачной модели '{name}' нет")
            await self._store.delete(name)
            await self._sync()

    # --- чат -------------------------------------------------------------------------------

    def _prepare(self, payload: JsonObject) -> JsonObject:
        result = {k: v for k, v in payload.items() if k not in _DROPPED}
        if self._config.private:
            provider = result.get("provider")
            base = provider if isinstance(provider, dict) else {}
            result["provider"] = {**base, "data_collection": "deny"}
        return result

    async def complete(self, spec: CloudSpec, payload: JsonObject) -> JsonObject:
        await self._ensure_allowed(spec)
        cost: float | None = None
        try:
            body = await self.client.complete(spec, self._prepare(payload))
            if "error" in body:
                raise GatewayError(502, "upstream_error", "Облачная модель вернула ошибку")
            cost = _cost(body)
            return body
        finally:
            self._record(cost)

    @asynccontextmanager
    async def stream(
        self, spec: CloudSpec, payload: JsonObject
    ) -> AsyncIterator[AsyncIterator[JsonObject]]:
        await self._ensure_allowed(spec)
        cost: float | None = None

        async def counted(chunks: AsyncIterator[JsonObject]) -> AsyncIterator[JsonObject]:
            nonlocal cost
            async for chunk in chunks:
                found = _cost(chunk)
                cost = cost if found is None else found
                yield chunk

        try:
            async with self.client.stream(spec, self._prepare(payload)) as chunks:
                yield counted(chunks)
        finally:
            self._record(cost)

    async def aclose(self) -> None:
        with contextlib.suppress(Exception):
            await self.client.aclose()
