"""Установка чат-моделей из каталога: загрузка, закрепление окна, проверка на видеокарте (этап 12).

Ход установок — в памяти процесса, по одной за раз. Готовая модель пишется в БД и в реестр: с этого
момента она доступна в `/v1/chat/completions` и в UI. Перезапуск шлюза прерывает установку; повтор
продолжает загрузку с того же места — скачанные куски хранит Ollama.
"""

import asyncio
import contextlib
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import Literal

import httpx
from loguru import logger

from ai_gateway.backends.ollama_admin import LocalModel, OllamaAdmin, OllamaError
from ai_gateway.errors import GatewayError, installed_model_not_found, invalid_state, model_exists
from ai_gateway.gpu import Gpu, GpuMonitor
from ai_gateway.hub import ModelHub, ModelInfo, Source, Variant, parse_source
from ai_gateway.installed import CheckResult, InstalledModel, ModelStore
from ai_gateway.lifecycle import ModelManager
from ai_gateway.memory import Shape, shape_from_metadata
from ai_gateway.registry import ModelRegistry, OllamaSpec

Stage = Literal["queued", "preparing", "downloading", "creating", "checking", "failed"]

# ошибка `ollama pull` 0.40.13: Hugging Face отдаёт мелкие файлы без финального перенаправления
_HF_PULL_BUG = "no Location header"


@dataclass
class InstallState:
    """Идущая или неудавшаяся установка."""

    name: str
    source: str
    context_length: int
    stage: Stage = "queued"
    completed: int = 0
    total: int = 0
    error: str | None = None


@dataclass(frozen=True, slots=True)
class GpuState:
    gpu: Gpu | None
    baseline_mb: int
    # False — фон без моделей ещё не видели, `baseline_mb` включает загруженные сейчас модели
    baseline_known: bool


def ollama_name(name: str) -> str:
    return f"aigw/{name}"


def _expected(shape: Shape | None, size: int, tokens: int) -> int | None:
    return None if shape is None else size + shape.context_bytes(tokens)


class ModelInstaller:
    def __init__(
        self,
        *,
        store: ModelStore,
        registry: ModelRegistry,
        manager: ModelManager,
        hub: ModelHub,
        admin: OllamaAdmin,
        gpu: GpuMonitor,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._registry = registry
        self._manager = manager
        self._hub = hub
        self._admin = admin
        self._gpu = gpu
        self._now = now
        self.installs: dict[str, InstallState] = {}
        self.checking: set[str] = set()
        self._tasks: dict[str, asyncio.Task[None]] = {}
        # установки идут по одной; замер не должен застать на карте вторую модель
        self._install_lock = asyncio.Lock()
        self._gpu_lock = asyncio.Lock()

    # --- жизненный цикл --------------------------------------------------------------------

    async def restore(self) -> None:
        """Возвращает в реестр модели, установленные раньше."""
        for model in await self._store.list():
            self._register(model)

    def _register(self, model: InstalledModel) -> None:
        spec = OllamaSpec(
            name=model.name,
            backend="ollama",
            model=model.ollama_model,
            context_length=model.context_length,
        )
        try:
            self._registry.add_chat(spec)
        except ValueError as error:
            # имя появилось в models.yaml позже — главнее файл
            logger.warning("{}", error)

    async def shutdown(self) -> None:
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task

    def _spawn(self, name: str, work: "asyncio.Task[None]") -> None:
        self._tasks[name] = work

        def forget(done: "asyncio.Task[None]") -> None:
            if self._tasks.get(name) is done:
                del self._tasks[name]

        work.add_done_callback(forget)

    # --- чтение ----------------------------------------------------------------------------

    async def models(self) -> list[InstalledModel]:
        return await self._store.list()

    async def _get(self, name: str) -> InstalledModel:
        for model in await self._store.list():
            if model.name == name:
                return model
        raise installed_model_not_found(name)

    async def foreign_models(self) -> list[LocalModel]:
        """Модели Ollama, которых нет в шлюзе; Ollama недоступна — пусто."""
        try:
            models = await self._admin.models()
        except OllamaError:
            return []
        known = {
            name
            for spec in self._registry.specs()
            if isinstance(spec, OllamaSpec)
            for name in (spec.model, f"{spec.model}:latest")
        }
        # модели для эмбеддингов в чате бесполезны
        return [
            m
            for m in models
            if m.name not in known and not m.name.startswith("aigw/") and "embed" not in m.name
        ]

    async def gpu_state(self) -> GpuState:
        idle = not any(s.loaded or s.active for s in self._manager.status())
        if idle:
            try:
                idle = not await self._admin.loaded()
            except OllamaError:
                idle = True  # Ollama не запущена — памяти не занимает
        gpu = await self._gpu.read(idle=idle)
        known = self._gpu.baseline_mb
        used = gpu.used_mb if gpu is not None else 0
        return GpuState(gpu, used if known is None else min(known, used), known is not None)

    async def inspect(self, source: Source) -> ModelInfo:
        """Устройство модели: скачанные — у Ollama, остальные — из каталога."""
        if not source.huggingface:
            wanted = str(source) if source.tag else f"{source}:latest"
            try:
                local = next((m for m in await self._admin.models() if m.name == wanted), None)
                if local is not None:
                    return _local_info(local, await self._admin.show(local.name))
            except OllamaError:
                pass  # Ollama недоступна — посмотреть модель всё равно можно
        return await self._hub.inspect(source)

    # --- установка -------------------------------------------------------------------------

    async def install(self, source: Source, name: str, context_length: int) -> InstallState:
        """Ставит установку в очередь; занятое имя — 409."""
        previous = self.installs.get(name)
        busy = previous is not None and previous.stage != "failed"
        if busy or self._registry.has(name):
            raise model_exists(name)
        state = InstallState(name, str(source), context_length)
        self.installs[name] = state
        self._spawn(name, asyncio.create_task(self._install(state)))
        return state

    async def _install(self, state: InstallState) -> None:
        try:
            async with self._install_lock:
                model = await self._run(state)
            state.stage = "checking"
            await self._try_check(model)
            self.installs.pop(state.name, None)
        except asyncio.CancelledError:
            raise
        except (GatewayError, OllamaError) as error:
            self._fail(state, error.message if isinstance(error, GatewayError) else str(error))
        except Exception:
            logger.exception("Установка модели {} не удалась", state.name)
            self._fail(state, "Внутренняя ошибка — подробности в журнале шлюза")

    @staticmethod
    def _fail(state: InstallState, message: str) -> None:
        logger.warning("Установка {} из {}: {}", state.name, state.source, message)
        state.stage, state.error = "failed", message

    async def _run(self, state: InstallState) -> InstalledModel:
        state.stage = "preparing"
        source = parse_source(state.source)
        info = await self.inspect(source)
        variant = next((v for v in info.variants if v.source == state.source), None)
        if variant is None:
            raise GatewayError(404, "model_not_found", "Такого варианта у модели нет")
        limit = info.shape.context_length if info.shape is not None else None
        if limit is not None and state.context_length > limit:
            raise GatewayError(
                400, "invalid_request_error", f"Окно модели — не больше {limit} токенов"
            )
        state.total = variant.size
        target = ollama_name(state.name)
        before = {m.name for m in await self._admin.models()}
        base = str(source) if source.tag else f"{source}:latest"

        state.stage = "downloading"
        pulled = await self._pull(state, base)
        state.stage = "creating"
        if pulled:
            await self._admin.create(target, context_length=state.context_length, base=base)
            if base not in before:
                await self._admin.delete(base)  # веса остаются у производной модели
        else:
            await self._create_from_files(state, source, target)
        model = InstalledModel(
            name=state.name,
            source=state.source,
            ollama_model=target,
            context_length=state.context_length,
            max_context_length=limit,
            size_bytes=variant.size,
            expected_bytes=_expected(info.shape, variant.size, state.context_length),
        )
        await self._store.add(model)
        self._register(model)
        logger.info("Установлена модель {} ({})", model.name, model.source)
        return model

    async def _pull(self, state: InstallState, base: str) -> bool:
        """`ollama pull`; `False` — упёрлись в известную ошибку, веса надо собрать самим."""
        try:
            async for completed, total in self._admin.pull(base):
                state.completed = completed
                state.total = max(state.total, total)
        except OllamaError as error:
            if _HF_PULL_BUG not in str(error):
                raise
            logger.info("Ollama не дочитала {}: собираем модель из файлов", base)
            return False
        return True

    async def _create_from_files(self, state: InstallState, source: Source, target: str) -> None:
        files = await self._hub.hf_files(source)
        state.stage = "downloading"
        ready = 0
        for digest, size in files.blobs:
            if not await self._admin.has_blob(digest):
                url = self._hub.hf_blob_url(source, digest)
                await self._admin.push_blob(digest, size, self._download(state, url, ready))
            ready += size
            state.completed = ready
        state.stage = "creating"
        names = ("model.gguf", "mmproj.gguf")
        await self._admin.create(
            target,
            context_length=state.context_length,
            files={n: digest for n, (digest, _) in zip(names, files.blobs, strict=False)},
            params=files.params,
        )

    async def _download(self, state: InstallState, url: str, ready: int) -> AsyncIterator[bytes]:
        async with self._hub.client.stream("GET", url, timeout=60.0) as response:
            if response.status_code != 200:
                raise httpx.RemoteProtocolError("Hugging Face не отдал файл")
            async for chunk in response.aiter_bytes(1024 * 1024):
                ready += len(chunk)
                state.completed = ready
                yield chunk

    # --- проверка --------------------------------------------------------------------------

    def _gpu_busy(self) -> bool:
        return any(s.active for s in self._manager.status())

    async def _try_check(self, model: InstalledModel) -> None:
        """Проверка после установки: занятая видеокарта — не повод считать установку неудачной."""
        if self._gpu_busy():
            return
        with contextlib.suppress(GatewayError):
            await self._check(model)

    async def _check(self, model: InstalledModel) -> None:
        self.checking.add(model.name)
        try:
            async with self._gpu_lock:
                try:
                    await self._admin.unload_all()
                except OllamaError as error:
                    raise invalid_state(str(error)) from error
                before = await self._gpu.read()
                vram: int | None = None
                speed: float | None = None
                failure: str | None = None
                try:
                    speed = await self._admin.probe(model.ollama_model)
                    after = await self._gpu.read()
                    if before is not None and after is not None:
                        vram = max(after.used_mb - before.used_mb, 0)
                except OllamaError as error:
                    failure = str(error)
                with contextlib.suppress(OllamaError):
                    await self._admin.unload_all()
            await self._store.set_check(model.name, CheckResult(vram, speed, failure, self._now()))
        finally:
            self.checking.discard(model.name)

    async def check(self, name: str) -> None:
        """Ручная проверка — в фоне; идёт распознавание или другая проверка — 409."""
        model = await self._get(name)
        if name in self.checking or name in self._tasks:
            raise invalid_state("Модель уже проверяется")
        if self._gpu_busy():
            raise invalid_state("Идёт распознавание — проверьте модель, когда оно закончится")
        self.checking.add(name)
        self._spawn(name, asyncio.create_task(self._check_quietly(model)))

    async def _check_quietly(self, model: InstalledModel) -> None:
        try:
            await self._check(model)
        except GatewayError as error:
            result = CheckResult(None, None, error.message, self._now())
            await self._store.set_check(model.name, result)

    # --- изменение и удаление --------------------------------------------------------------

    async def set_context(self, name: str, context_length: int) -> None:
        """Другое окно: модель пересоздаётся без копирования весов и проверяется заново."""
        model = await self._get(name)
        if name in self._tasks:
            raise invalid_state("Модель сейчас проверяется")
        if model.max_context_length is not None and context_length > model.max_context_length:
            raise GatewayError(
                400,
                "invalid_request_error",
                f"Окно модели — не больше {model.max_context_length} токенов",
                param="context_length",
            )
        try:
            await self._admin.create(
                model.ollama_model, context_length=context_length, base=model.ollama_model
            )
            shape = _shape(await self._admin.show(model.ollama_model))
        except OllamaError as error:
            raise GatewayError(502, "upstream_error", str(error)) from error
        expected = _expected(shape, model.size_bytes, context_length)
        await self._store.set_context(name, context_length, expected)
        model = replace(model, context_length=context_length, expected_bytes=expected, check=None)
        self._register(model)
        self._spawn(name, asyncio.create_task(self._try_check(model)))

    async def remove(self, name: str) -> None:
        """Удаляет модель с диска, отменяет установку или убирает неудачную из списка."""
        task = self._tasks.get(name)
        if name in self.installs:
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
            self.installs.pop(name, None)
            # отмена могла прийти, когда модель уже создана
            if not any(m.name == name for m in await self._store.list()):
                with contextlib.suppress(OllamaError):
                    await self._admin.delete(ollama_name(name))
                return
        elif task is not None:
            raise invalid_state("Модель сейчас проверяется")
        model = await self._get(name)
        try:
            await self._admin.delete(model.ollama_model)
        except OllamaError as error:
            raise GatewayError(502, "upstream_error", str(error)) from error
        await self._store.delete(name)
        self._registry.remove_chat(name)


def _shape(shown: dict[str, object]) -> Shape | None:
    info = shown.get("model_info")
    return shape_from_metadata(info) if isinstance(info, dict) else None


def _local_info(model: LocalModel, shown: dict[str, object]) -> ModelInfo:
    info = shown.get("model_info")
    count = info.get("general.parameter_count") if isinstance(info, dict) else None
    capabilities = shown.get("capabilities")
    return ModelInfo(
        source=model.name,
        parameters=count if isinstance(count, int) else None,
        vision=isinstance(capabilities, list) and "vision" in capabilities,
        shape=_shape(shown),
        variants=(Variant(model.name, model.name.rpartition(":")[2], model.size),),
    )
