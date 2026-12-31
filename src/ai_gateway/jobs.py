"""Исполнитель распознаваний и фоновый воркер (этап 4).

`TranscriptionService.execute()` — единый путь для фоновых задач (их по одной берёт `Worker`)
и синхронного `/v1/audio/transcriptions` (`run_sync`, сразу, под `asyncio.shield`). Ход и флаг
отмены живут в памяти процесса: процесс один (uvicorn с одним воркером), писать прогресс
в БД незачем.
"""

import asyncio
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from loguru import logger
from starlette.datastructures import UploadFile

from ai_gateway.backends.base import (
    DiarizationBackend,
    DiarizationOptions,
    Segment,
    TranscriptionBackend,
    TranscriptionCancelled,
    TranscriptionHooks,
    TranscriptionOptions,
    TranscriptionResult,
)
from ai_gateway.backends.opus import encode_opus
from ai_gateway.diarization import (
    DIARIZATION_ACTIVE,
    Speakers,
    apply_names,
    label_turns,
)
from ai_gateway.errors import (
    GatewayError,
    audio_not_found,
    diarization_unavailable,
    internal_error,
    invalid_state,
    model_unavailable,
    transcription_cancelled,
    transcription_not_found,
)
from ai_gateway.files import DataDir
from ai_gateway.languages import LANGUAGES
from ai_gateway.lifecycle import ModelManager, run_blocking
from ai_gateway.registry import ModelRegistry
from ai_gateway.store import (
    NewTranscription,
    Source,
    TranscriptionParams,
    TranscriptionRecord,
    TranscriptionStore,
)

# признаки нехватки памяти GPU в ошибках CTranslate2 / cuBLAS / cuDNN
_OOM_MARKERS = ("out of memory", "alloc_failed")
DELETE_WAIT = 30.0
WORKER_IDLE = 30.0
WORKER_ERROR_PAUSE = 5.0

# повтор этих ошибок бессмыслен — загрузка не хранится
_NOT_RETRYABLE = frozenset({"invalid_audio", "upload_missing"})

# исход execute: результат, ошибка для клиента синхронного запроса или None (отменено)
Outcome = TranscriptionResult | GatewayError | None


def _bad_param(param: str, message: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param=param)


def _is_gpu_oom(exc: RuntimeError) -> bool:
    text = str(exc).lower()
    return any(marker in text for marker in _OOM_MARKERS)


def prepare_params(
    registry: ModelRegistry,
    manager: ModelManager,
    *,
    model: str,
    language: str | None,
    prompt: str | None,
    temperature: float,
    word_timestamps: bool,
    hotwords: str | None = None,
) -> TranscriptionParams:
    """Проверки до чтения файла: не-речевая модель не должна попадать в VRAM."""
    if language and language not in LANGUAGES:
        raise _bad_param("language", f"Неизвестный код языка '{language}'")
    spec = registry.resolve(model, "transcription")
    if not isinstance(manager.backend(spec.name), TranscriptionBackend):
        raise _bad_param("model", f"Модель '{spec.name}' не распознаёт речь")
    return TranscriptionParams(
        model=spec.name,
        language=language or None,
        prompt=prompt or None,
        temperature=temperature,
        word_timestamps=word_timestamps,
        hotwords=hotwords,
    )


@dataclass
class RunState:
    """Выполняющееся распознавание: ход и готовый текст (пишет поток инференса), флаг остановки."""

    progress: float = 0.0
    segments: list[Segment] = field(default_factory=list)
    stop: threading.Event = field(default_factory=threading.Event)
    done: asyncio.Event = field(default_factory=asyncio.Event)


class TranscriptionService:
    def __init__(
        self,
        store: TranscriptionStore,
        manager: ModelManager,
        files: DataDir,
        *,
        max_upload_mb: int,
        encode: Callable[[Path, Path], int] = encode_opus,
        diarization_model: str | None = None,
    ) -> None:
        self._diarization_model = diarization_model
        self._store = store
        self._manager = manager
        self._files = files
        self._max_upload_mb = max_upload_mb
        self._encode = encode
        self._runs: dict[uuid.UUID, RunState] = {}
        self._wake = asyncio.Event()
        # синхронные распознавания доживают после обрыва соединения клиента
        self._detached: set[asyncio.Task[Outcome]] = set()

    @property
    def files(self) -> DataDir:
        return self._files

    # --- приём ---------------------------------------------------------------------------

    async def _accept(
        self,
        upload: UploadFile,
        params: TranscriptionParams,
        *,
        title: str | None,
        source: Source,
        status: str,
        diarization: DiarizationOptions | None = None,
    ) -> TranscriptionRecord:
        tid = uuid.uuid4()
        filename = upload.filename or "audio"
        rel = self._files.upload_rel(tid, filename)
        await self._files.save_upload(upload, rel, max_upload_mb=self._max_upload_mb)
        try:
            return await self._store.create(
                NewTranscription(
                    id=tid,
                    status="running" if status == "running" else "queued",
                    source=source,
                    title=title or filename,
                    filename=filename,
                    params=params,
                    upload_path=rel,
                    diarization=diarization,
                )
            )
        except BaseException:
            self._files.remove(rel)
            raise

    async def submit(
        self,
        upload: UploadFile,
        params: TranscriptionParams,
        *,
        title: str | None,
        source: Source = "ui",
        diarization: DiarizationOptions | None = None,
    ) -> TranscriptionRecord:
        """Фоновое распознавание: запись `queued`, воркер возьмёт её в свою очередь.

        `diarization` — разметка спикеров сразу после распознавания (тем же воркером).
        """
        if diarization is not None and self._diarization_model is None:
            raise diarization_unavailable()
        record = await self._accept(
            upload, params, title=title, source=source, status="queued", diarization=diarization
        )
        self.wake()
        return record

    async def run_sync(
        self, upload: UploadFile, params: TranscriptionParams
    ) -> TranscriptionResult:
        """Синхронное распознавание (`/v1/audio/transcriptions`): сразу, с записью в историю."""
        record = await self._accept(upload, params, title=None, source="api", status="running")
        task = asyncio.create_task(self.execute(record))
        self._detached.add(task)
        task.add_done_callback(self._detached.discard)
        # обрыв соединения отменяет только ожидание: работа доводится и сохраняется
        outcome = await asyncio.shield(task)
        if outcome is None:
            raise transcription_cancelled()
        if isinstance(outcome, GatewayError):
            raise outcome
        return outcome

    # --- исполнение ----------------------------------------------------------------------

    async def execute(self, record: TranscriptionRecord) -> Outcome:
        """Распознаёт запись `running`; итог — в хранилище, `RunState` живёт до конца."""
        state = RunState()
        self._runs[record.id] = state
        try:
            return await self._execute(record, state)
        finally:
            self._runs.pop(record.id, None)
            state.done.set()

    @staticmethod
    def _keeps_upload(record: TranscriptionRecord, code: str | None) -> bool:
        """Загрузка хранится ради «Повторить» только у задач UI и только для повторяемых ошибок:
        вызов SDK повторяет сам клиент, а битый файл повтором не исправить."""
        return record.source == "ui" and code not in _NOT_RETRYABLE

    async def _fail(self, record: TranscriptionRecord, error: GatewayError) -> GatewayError:
        keep = self._keeps_upload(record, error.code)
        await self._store.fail(record.id, error.code, error.message, keep_upload=keep)
        if not keep:
            self._files.remove(record.upload_path)
        return error

    async def _execute(self, record: TranscriptionRecord, state: RunState) -> Outcome:
        path = None if record.upload_path is None else self._files.resolve(record.upload_path)
        if path is None or not path.exists():
            return await self._fail(
                record, GatewayError(400, "upload_missing", "Файл загрузки не найден")
            )
        params = record.params
        options = TranscriptionOptions(
            language=params.language,
            prompt=params.prompt,
            temperature=params.temperature,
            word_timestamps=params.word_timestamps,
            hotwords=params.hotwords,
        )

        def on_progress(fraction: float) -> None:
            state.progress = fraction  # из потока инференса; присваивание float атомарно

        hooks = TranscriptionHooks(
            on_progress=on_progress,
            should_stop=state.stop.is_set,
            on_segment=state.segments.append,  # append тоже атомарен
        )
        try:
            async with self._manager.acquire(params.model) as backend:
                # отменили, пока ждали модель (её держала другая задача) — инференс не нужен
                if state.stop.is_set():
                    raise TranscriptionCancelled
                if not isinstance(backend, TranscriptionBackend):
                    raise _bad_param("model", f"Модель '{params.model}' не распознаёт речь")
                result = await run_blocking(backend.transcribe, path, options, hooks)
        except TranscriptionCancelled:
            keep = self._keeps_upload(record, None)
            await self._store.cancel(record.id, keep_upload=keep)
            if not keep:
                self._files.remove(record.upload_path)
            return None
        except GatewayError as exc:
            return await self._fail(record, exc)
        except RuntimeError as exc:
            if _is_gpu_oom(exc):
                return await self._fail(
                    record, model_unavailable(f"Модели {params.model} не хватило памяти: {exc}")
                )
            logger.exception("Ошибка распознавания {}", record.id)
            return await self._fail(record, internal_error())
        except Exception:
            logger.exception("Ошибка распознавания {}", record.id)
            return await self._fail(record, internal_error())

        audio_rel: str | None = self._files.audio_rel(record.id)
        audio_bytes: int | None = None
        try:
            audio_bytes = await run_blocking(
                self._encode, path, self._files.resolve(self._files.audio_rel(record.id))
            )
        except Exception as exc:  # плеер в истории — не повод терять расшифровку
            logger.warning("Не удалось сохранить аудио {}: {}", record.id, exc)
            audio_rel = None
        await self._store.finish(record.id, result, audio_rel, audio_bytes)
        self._files.remove(record.upload_path)
        logger.info(
            "Распознано: модель={}, аудио={:.1f} с, запись={}",
            params.model,
            result.duration,
            record.id,
        )
        return result

    # --- разметка спикеров ----------------------------------------------------------------

    @property
    def diarization_model(self) -> str | None:
        return self._diarization_model

    async def execute_diarization(self, record: TranscriptionRecord) -> Speakers | None:
        """Размечает готовую запись (разметка `running`); итог — в хранилище."""
        state = RunState()
        self._runs[record.id] = state
        try:
            return await self._diarize(record, state)
        finally:
            self._runs.pop(record.id, None)
            state.done.set()

    async def _diarize(self, record: TranscriptionRecord, state: RunState) -> Speakers | None:
        model = self._diarization_model
        if model is None:
            await self._store.fail_diarization(record.id, "Разметка спикеров не настроена")
            return None
        path = None if record.audio_path is None else self._files.resolve(record.audio_path)
        if path is None or not path.exists():
            await self._store.fail_diarization(record.id, "Аудио для этой записи нет")
            return None
        num = record.diarization.num_speakers if record.diarization is not None else None
        options = DiarizationOptions(num_speakers=num)

        def on_progress(fraction: float) -> None:
            state.progress = fraction

        hooks = TranscriptionHooks(on_progress=on_progress, should_stop=state.stop.is_set)
        try:
            async with self._manager.acquire(model) as backend:
                if state.stop.is_set():
                    raise TranscriptionCancelled
                if not isinstance(backend, DiarizationBackend):
                    raise GatewayError(
                        500, "internal_error", f"Модель '{model}' не размечает спикеров"
                    )
                turns = await run_blocking(backend.diarize, path, options, hooks)
        except TranscriptionCancelled:
            await self._store.cancel_diarization(record.id)
            return None
        except GatewayError as exc:
            await self._store.fail_diarization(record.id, exc.message)
            return None
        except RuntimeError as exc:
            message = (
                f"Модели {model} не хватило памяти"
                if _is_gpu_oom(exc)
                else "Внутренняя ошибка разметки"
            )
            if not _is_gpu_oom(exc):
                logger.exception("Ошибка разметки {}", record.id)
            await self._store.fail_diarization(record.id, message)
            return None
        except Exception:
            logger.exception("Ошибка разметки {}", record.id)
            await self._store.fail_diarization(record.id, "Внутренняя ошибка разметки")
            return None

        speakers = Speakers(model=model, turns=label_turns(turns))
        await self._store.finish_diarization(record.id, speakers)
        logger.info(
            "Размечено: модель={}, спикеров={}, запись={}", model, len(speakers.labels), record.id
        )
        return speakers

    async def request_diarization(
        self, tid: uuid.UUID, options: DiarizationOptions
    ) -> TranscriptionRecord:
        """Разметка (или повторная разметка) готовой записи — в очередь воркера."""
        if self._diarization_model is None:
            raise diarization_unavailable()
        record = await self._get(tid)
        if record.status != "done":
            raise invalid_state("Разметить можно только готовое распознавание")
        if record.audio_path is None:
            raise audio_not_found()
        queued = await self._store.request_diarization(tid, options)
        if queued is None:
            raise invalid_state("Разметка уже в очереди или идёт")
        self.wake()
        return queued

    async def rename_speakers(self, tid: uuid.UUID, names: dict[str, str]) -> Speakers:
        await self._get(tid)
        speakers = await self._store.get_speakers(tid)
        if speakers is None:
            raise invalid_state("У записи нет разметки спикеров")
        try:
            renamed = apply_names(speakers, names)
        except KeyError as exc:
            raise GatewayError(
                400, "speaker_not_found", f"Нет спикера '{exc.args[0]}'", param="names"
            ) from exc
        if not await self._store.save_speakers(tid, renamed):
            raise invalid_state("У записи нет разметки спикеров")
        return renamed

    async def clear_speakers(self, tid: uuid.UUID) -> None:
        await self._get(tid)
        if not await self._store.clear_speakers(tid):
            raise invalid_state("Разметка ещё идёт — сначала отмените её")

    def diarization_progress(self, record: TranscriptionRecord) -> float | None:
        d = record.diarization
        if d is None or d.status not in DIARIZATION_ACTIVE or record.status != "done":
            return None
        if d.status == "queued":
            return 0.0
        state = self._runs.get(record.id)
        return 0.0 if state is None else state.progress

    # --- управление ----------------------------------------------------------------------

    async def _get(self, tid: uuid.UUID) -> TranscriptionRecord:
        record = await self._store.get(tid)
        if record is None:
            raise transcription_not_found(tid)
        return record

    async def cancel(self, tid: uuid.UUID) -> TranscriptionRecord:
        """`queued` — отменяется сразу; `running` — флаг остановки, статус выставит execute.

        У готовой записи отменяется её разметка спикеров (по тем же правилам)."""
        record = await self._get(tid)
        d = record.diarization
        if record.status == "done" and d is not None and d.status in DIARIZATION_ACTIVE:
            state = self._runs.get(tid)
            if d.status == "queued" or state is None:
                await self._store.cancel_diarization(tid)
                return await self._get(tid)
            state.stop.set()
            return record
        if record.status == "queued":
            await self._store.cancel(tid)
            return await self._get(tid)
        if record.status != "running":
            raise invalid_state("Распознавание уже завершено")
        state = self._runs.get(tid)
        if state is None:
            # running без исполнителя в этом процессе (не должно случаться после recover)
            await self._store.cancel(tid)
            return await self._get(tid)
        state.stop.set()
        return record

    async def retry(self, tid: uuid.UUID) -> TranscriptionRecord:
        await self._get(tid)
        record = await self._store.requeue(tid)
        if record is None:
            raise invalid_state("Повторить можно только упавшее или отменённое распознавание")
        self.wake()
        return record

    async def delete(self, tid: uuid.UUID) -> None:
        """Удаляет запись и её файлы; выполняющуюся сначала останавливает."""
        await self._get(tid)
        state = self._runs.get(tid)
        if state is not None:
            state.stop.set()
            try:
                async with asyncio.timeout(DELETE_WAIT):
                    await state.done.wait()
            except TimeoutError as exc:
                raise invalid_state("Распознавание ещё останавливается, повторите позже") from exc
        deleted = await self._store.delete(tid)
        if deleted is not None:
            self._files.remove(deleted.upload_path)
            self._files.remove(deleted.audio_path)
            if deleted.audio_path is None:
                # аудио могло записаться, пока шла остановка
                self._files.remove(self._files.audio_rel(tid))

    def progress(self, record: TranscriptionRecord) -> float | None:
        if record.status == "done":
            return 1.0
        if record.status == "queued":
            return 0.0
        if record.status == "running":
            state = self._runs.get(record.id)
            return 0.0 if state is None else state.progress
        return None

    def partial(self, record: TranscriptionRecord, after: int) -> list[Segment]:
        """Уже распознанные сегменты с номера `after`; у записи не в работе — пусто."""
        state = self._runs.get(record.id)
        return [] if record.status != "running" or state is None else state.segments[after:]

    def wake(self) -> None:
        self._wake.set()

    async def wait_for_work(self, seconds: float) -> None:
        """Ждёт `wake()` (новая или повторённая задача) не дольше `seconds` секунд."""
        try:
            async with asyncio.timeout(seconds):
                await self._wake.wait()
        except TimeoutError:
            pass
        self._wake.clear()

    async def recover(self) -> None:
        """Старт: прерванные рестартом задачи — обратно в очередь, файлы-сироты — удалить."""
        requeued = await self._store.requeue_running()
        removed = self._files.remove_orphans(await self._store.file_paths())
        if requeued or removed:
            logger.info("Восстановление: в очередь {}, удалено файлов {}", requeued, removed)


class Worker:
    """Фоновая задача lifespan: берёт работу по одной (FIFO по двум очередям) и исполняет —
    распознавание или разметку спикеров; GPU-задачи никогда не идут параллельно."""

    def __init__(
        self,
        service: TranscriptionService,
        store: TranscriptionStore,
        *,
        idle_timeout: float = WORKER_IDLE,
        error_pause: float = WORKER_ERROR_PAUSE,
    ) -> None:
        self._service = service
        self._store = store
        self._idle_timeout = idle_timeout
        self._error_pause = error_pause

    async def run(self) -> None:
        while True:
            try:
                claim = await self._store.claim_work()
            except Exception:
                logger.exception("Воркер: не удалось взять задачу из очереди")
                await asyncio.sleep(self._error_pause)
                continue
            if claim is None:
                await self._service.wait_for_work(self._idle_timeout)
                continue
            try:
                if claim.kind == "diarization":
                    await self._service.execute_diarization(claim.record)
                else:
                    await self._service.execute(claim.record)
            except Exception:
                # например, БД пропала на finish: запись останется running до рестарта
                logger.exception("Воркер: ошибка исполнения {}", claim.record.id)
