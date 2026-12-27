"""Сторонние шлюзы (этап 14): адреса, ключи, модели и запросы к ним. Траты не учитываются."""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Collection
from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Literal, Protocol

import httpx
from loguru import logger
from pydantic import BaseModel, TypeAdapter, ValidationError
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.custom import CustomGateway, ListedModel, candidate_urls
from ai_gateway.db.models import GatewayModelRow, GatewayRow
from ai_gateway.db.session import session_scope
from ai_gateway.errors import GatewayError, model_exists
from ai_gateway.private_file import write_private
from ai_gateway.registry import GatewaySpec, ModelRegistry

CHECK_TOKENS = 16


@dataclass(frozen=True, slots=True)
class Gateway:
    id: uuid.UUID
    name: str
    url: str


@dataclass(frozen=True, slots=True)
class GatewayModel:
    name: str
    gateway_id: uuid.UUID
    model: str
    context_length: int


class GatewayStore(Protocol):
    """Шлюзы и их модели; ошибки соединения с БД — 503 `database_unavailable`."""

    async def gateways(self) -> list[Gateway]: ...
    async def models(self) -> list[GatewayModel]: ...
    async def add(self, gateway: Gateway) -> None: ...
    async def update(self, gateway: Gateway) -> None: ...
    async def delete(self, gateway_id: uuid.UUID) -> None: ...
    async def add_model(self, model: GatewayModel) -> None: ...
    async def delete_model(self, name: str) -> None: ...


class SqlGatewayStore:
    """`GatewayStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def gateways(self) -> list[Gateway]:
        async with self._session() as session:
            rows = await session.scalars(select(GatewayRow).order_by(GatewayRow.created_at))
            return [Gateway(row.id, row.name, row.url) for row in rows]

    async def models(self) -> list[GatewayModel]:
        async with self._session() as session:
            rows = await session.scalars(
                select(GatewayModelRow).order_by(GatewayModelRow.created_at)
            )
            return [
                GatewayModel(row.name, row.gateway_id, row.model, row.context_length)
                for row in rows
            ]

    async def add(self, gateway: Gateway) -> None:
        async with self._session() as session:
            session.add(GatewayRow(**asdict(gateway)))

    async def update(self, gateway: Gateway) -> None:
        async with self._session() as session:
            await session.execute(
                update(GatewayRow)
                .where(GatewayRow.id == gateway.id)
                .values(name=gateway.name, url=gateway.url)
            )

    async def delete(self, gateway_id: uuid.UUID) -> None:
        async with self._session() as session:
            await session.execute(delete(GatewayRow).where(GatewayRow.id == gateway_id))

    async def add_model(self, model: GatewayModel) -> None:
        async with self._session() as session:
            session.add(GatewayModelRow(**asdict(model)))

    async def delete_model(self, name: str) -> None:
        async with self._session() as session:
            await session.execute(delete(GatewayModelRow).where(GatewayModelRow.name == name))


class StoredKey(BaseModel):
    """Ключ вместе с адресом, для которого его ввели: на другой адрес он не уйдёт."""

    url: str
    key: str


_KEYS: TypeAdapter[dict[str, StoredKey]] = TypeAdapter(dict[str, StoredKey])


class KeysFile:
    """`secrets/gateways.json`: id шлюза → адрес и ключ."""

    def __init__(self, path: Path) -> None:
        self._path = path

    def load(self) -> dict[str, StoredKey]:
        try:
            return _KEYS.validate_json(self._path.read_bytes())
        except FileNotFoundError:
            return {}
        except (OSError, ValidationError) as error:
            # текст ошибки валидации содержит значения полей — в лог только её тип
            logger.error("Не прочитан {}: {}", self._path, type(error).__name__)
            return {}

    def save(self, keys: dict[str, StoredKey]) -> None:
        write_private(self._path, _KEYS.dump_json(keys).decode())


@dataclass(frozen=True, slots=True)
class GatewayState:
    id: uuid.UUID
    name: str
    url: str
    key_hint: str | None
    models: list[GatewayModel]


@dataclass(frozen=True, slots=True)
class CheckResult:
    reply: str
    # как назвал модель сам шлюз
    model: str | None


def _not_found() -> GatewayError:
    return GatewayError(404, "gateway_not_found", "Шлюз не найден")


async def _nothing() -> Collection[str]:
    return ()


class GatewayService:
    def __init__(
        self,
        *,
        store: GatewayStore,
        registry: ModelRegistry,
        file: KeysFile,
        client: httpx.AsyncClient | None = None,
        taken: Callable[[], Awaitable[Collection[str]]] = _nothing,
    ) -> None:
        """`taken` — имена, занятые моделями, которых сейчас нет в реестре (OpenRouter отключён)."""
        self._store = store
        self._registry = registry
        self._file = file
        self._keys = file.load()
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=300.0, write=60.0, pool=10.0)
        )
        self._taken = taken
        self._gateways: dict[uuid.UUID, Gateway] = {}
        self._registered: set[str] = set()
        self._lock = asyncio.Lock()

    # --- шлюзы -----------------------------------------------------------------------------

    def _key(self, gateway: Gateway) -> str | None:
        stored = self._keys.get(str(gateway.id))
        return stored.key if stored is not None and stored.url == gateway.url else None

    def _proxy(self, gateway_id: uuid.UUID) -> CustomGateway:
        gateway = self._gateways.get(gateway_id)
        if gateway is None:
            raise _not_found()
        key = self._key(gateway)
        return CustomGateway(self._client, name=gateway.name, url=gateway.url, key=key)

    async def _locate(self, name: str, urls: list[str], key: str | None) -> str:
        """Адрес, по которому шлюз отдаёт список моделей; списка нет — самый вероятный."""
        failure: GatewayError | None = None
        answered: str | None = None
        for url in urls:
            try:
                found = await CustomGateway(self._client, name=name, url=url, key=key).catalog()
            except GatewayError as error:
                failure = failure or error
                continue
            if found is not None:
                return url
            answered = answered or url
        if failure is not None:
            raise failure
        assert answered is not None
        return answered

    async def _check_name(self, name: str, own: uuid.UUID | None = None) -> None:
        for gateway in await self._store.gateways():
            if gateway.id != own and gateway.name.casefold() == name.casefold():
                raise GatewayError(
                    409, "gateway_exists", f"Шлюз «{gateway.name}» уже есть", param="name"
                )

    async def _save_key(self, gateway: Gateway, key: str | None) -> None:
        keys = {gid: stored for gid, stored in self._keys.items() if gid != str(gateway.id)}
        if key is not None:
            keys[str(gateway.id)] = StoredKey(url=gateway.url, key=key)
        await asyncio.to_thread(self._file.save, keys)
        self._keys = keys

    async def _state(self, gateway: Gateway) -> GatewayState:
        key = self._key(gateway)
        models = [m for m in await self._store.models() if m.gateway_id == gateway.id]
        hint = None if key is None else key[-4:] if len(key) >= 12 else ""
        return GatewayState(gateway.id, gateway.name, gateway.url, hint, models)

    async def states(self) -> list[GatewayState]:
        return [await self._state(gateway) for gateway in await self._store.gateways()]

    async def create(self, name: str, url: str, key: str | None) -> GatewayState:
        await self._check_name(name)
        found = await self._locate(name, candidate_urls(url), key)
        gateway = Gateway(uuid.uuid4(), name, found)
        async with self._lock:
            await self._check_name(name)
            await self._save_key(gateway, key)
            try:
                await self._store.add(gateway)
            except Exception:
                await self._save_key(gateway, None)
                raise
            await self._sync()
        return await self._state(gateway)

    async def update(
        self,
        gateway_id: uuid.UUID,
        *,
        name: str | None,
        url: str | None,
        key: str | None | Literal[False],
    ) -> GatewayState:
        """`key=False` — ключ не меняли; `None` — убрали."""
        current = await self._find(gateway_id)
        changed = current if name is None else replace(current, name=name)
        await self._check_name(changed.name, gateway_id)
        old_key = self._key(current)
        urls = [current.url] if url is None else candidate_urls(url)
        same = current.url in urls
        if not same and key is False and old_key is not None:
            raise GatewayError(
                400, "key_required", "Адрес изменился: введите ключ заново", param="key"
            )
        new_key = old_key if key is False else key
        if not same or new_key != old_key:
            found = await self._locate(changed.name, [current.url] if same else urls, new_key)
            changed = replace(changed, url=found)
        async with self._lock:
            await self._find(gateway_id)
            await self._store.update(changed)
            await self._save_key(changed, new_key)
            await self._sync()
        return await self._state(changed)

    async def _find(self, gateway_id: uuid.UUID) -> Gateway:
        for gateway in await self._store.gateways():
            if gateway.id == gateway_id:
                return gateway
        raise _not_found()

    async def remove(self, gateway_id: uuid.UUID) -> None:
        async with self._lock:
            gateway = await self._find(gateway_id)
            await self._store.delete(gateway_id)
            await self._save_key(gateway, None)
            await self._sync()

    # --- модели ----------------------------------------------------------------------------

    async def restore(self) -> None:
        async with self._lock:
            await self._sync()

    async def _sync(self) -> None:
        """Реестр = сохранённые модели сторонних шлюзов."""
        self._gateways = {gateway.id: gateway for gateway in await self._store.gateways()}
        models = await self._store.models()
        for name in self._registered:
            self._registry.remove_chat(name)
        self._registered.clear()
        for model in models:
            if self._registry.has(model.name):
                logger.warning("Модель стороннего шлюза {}: имя уже занято", model.name)
                continue
            self._registry.add_chat(
                GatewaySpec(
                    name=model.name,
                    model=model.model,
                    context_length=model.context_length,
                    gateway_id=model.gateway_id,
                    provider=self._gateways[model.gateway_id].name,
                )
            )
            self._registered.add(model.name)

    async def catalog(self, gateway_id: uuid.UUID) -> list[ListedModel] | None:
        return await self._proxy(gateway_id).catalog()

    async def add_model(
        self, gateway_id: uuid.UUID, model: str, name: str, context_length: int
    ) -> GatewayModel:
        async with self._lock:
            await self._find(gateway_id)
            own = {m.name for m in await self._store.models()}
            if self._registry.has(name) or name in own or name in await self._taken():
                raise model_exists(name)
            added = GatewayModel(name, gateway_id, model, context_length)
            await self._store.add_model(added)
            await self._sync()
        return added

    async def remove_model(self, name: str) -> None:
        async with self._lock:
            await self._find_model(name)
            await self._store.delete_model(name)
            await self._sync()

    async def _find_model(self, name: str) -> GatewayModel:
        for model in await self._store.models():
            if model.name == name:
                return model
        raise GatewayError(404, "model_not_found", f"Модели '{name}' среди сторонних нет")

    async def check(self, name: str) -> CheckResult:
        """Один короткий запрос: отвечает ли модель."""
        model = await self._find_model(name)
        spec = GatewaySpec(
            name=name,
            model=model.model,
            context_length=model.context_length,
            gateway_id=model.gateway_id,
            provider="",
        )
        question = {"role": "user", "content": "Ответь одним словом: ок"}
        body = await self.complete(
            spec, {"model": model.model, "messages": [question], "max_tokens": CHECK_TOKENS}
        )
        reply, answered = "", body.get("model")
        choices = body.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            message = choices[0].get("message")
            content = message.get("content") if isinstance(message, dict) else None
            reply = content.strip()[:200] if isinstance(content, str) else ""
        return CheckResult(reply, answered[:200] if isinstance(answered, str) else None)

    # --- чат -------------------------------------------------------------------------------

    async def complete(self, spec: GatewaySpec, payload: JsonObject) -> JsonObject:
        return await self._proxy(spec.gateway_id).complete(spec, payload)

    def stream(
        self, spec: GatewaySpec, payload: JsonObject
    ) -> AbstractAsyncContextManager[AsyncIterator[JsonObject]]:
        return self._proxy(spec.gateway_id).stream(spec, payload)

    async def aclose(self) -> None:
        with contextlib.suppress(Exception):
            await self._client.aclose()
