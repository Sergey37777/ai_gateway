"""`/api/transcriptions…` — фоновые распознавания и история (собственный API шлюза, не OpenAI)."""

import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from pydantic import BaseModel, Field
from starlette.responses import FileResponse, JSONResponse, Response

from ai_gateway.api.deps import get_manager, get_registry, get_service, get_store
from ai_gateway.backends.base import DiarizationOptions
from ai_gateway.diarization import MAX_SPEAKERS, Speakers, speakers_json
from ai_gateway.edits import EditTarget, SegmentRef, WordRange
from ai_gateway.errors import GatewayError, transcription_not_found
from ai_gateway.formatting import is_response_format, render, verbose_body
from ai_gateway.jobs import TranscriptionService, prepare_params
from ai_gateway.lifecycle import ModelManager
from ai_gateway.registry import ModelRegistry
from ai_gateway.store import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    EditState,
    ListQuery,
    TranscriptionRecord,
    TranscriptionStore,
    decode_cursor,
    encode_cursor,
    is_status,
)

router = APIRouter()

MAX_TITLE = 200
# вместе со служебными токенами помещается в половину окна декодера Whisper (этап 8)
MAX_HOTWORDS = 400
MAX_EDIT_TEXT = 10_000


def iso(value: datetime | None) -> str | None:
    if value is None:
        return None
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def diarization_json(
    record: TranscriptionRecord, progress: float | None
) -> dict[str, object] | None:
    """Состояние разметки спикеров (этап 7, §5.4); `null` — разметку не запрашивали."""
    d = record.diarization
    if d is None:
        return None
    return {
        "status": d.status,
        "error": (
            {"code": "diarization_failed", "message": d.error or ""}
            if d.status == "failed"
            else None
        ),
        "progress": progress,
        "num_speakers": d.num_speakers,
        "speakers": d.speakers,
    }


def transcription_json(
    record: TranscriptionRecord,
    *,
    progress: float | None,
    queue_position: int | None,
    snippet: str | None = None,
    diarization_progress: float | None = None,
) -> dict[str, object]:
    """Объект распознавания (спецификация этапа 4, §7.1; этап 7 — поле `diarization`)."""
    body: dict[str, object] = {
        "id": str(record.id),
        "status": record.status,
        "source": record.source,
        "title": record.title,
        "filename": record.filename,
        "model": record.params.model,
        "language": record.language,
        "duration": record.duration,
        "progress": progress,
        "queue_position": queue_position,
        "error": (
            {"code": record.error_code, "message": record.error_message or ""}
            if record.status == "failed" and record.error_code is not None
            else None
        ),
        "has_audio": record.audio_path is not None,
        # «Повторить» возможно, только пока хранится загрузка
        "retryable": record.status in ("failed", "cancelled") and record.upload_path is not None,
        "created_at": iso(record.created_at),
        "started_at": iso(record.started_at),
        "finished_at": iso(record.finished_at),
        "diarization": diarization_json(record, diarization_progress),
    }
    if snippet is not None:
        body["snippet"] = snippet
    return body


def _parse_id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError as exc:
        raise transcription_not_found(value) from exc


async def _record(store: TranscriptionStore, tid: str) -> TranscriptionRecord:
    record = await store.get(_parse_id(tid))
    if record is None:
        raise transcription_not_found(tid)
    return record


async def _json(
    service: TranscriptionService, store: TranscriptionStore, record: TranscriptionRecord
) -> dict[str, object]:
    position = await store.queue_position(record.id) if record.status == "queued" else None
    return transcription_json(
        record,
        progress=service.progress(record),
        queue_position=position,
        diarization_progress=service.diarization_progress(record),
    )


def _num_speakers(value: int | None) -> int | None:
    if value is not None and not 1 <= value <= MAX_SPEAKERS:
        raise GatewayError(
            400,
            "invalid_request_error",
            f"Число спикеров — от 1 до {MAX_SPEAKERS}",
            param="num_speakers",
        )
    return value


def _hotwords(value: str | None) -> str | None:
    text = (value or "").strip()
    if len(text) > MAX_HOTWORDS or "\x00" in text:
        raise GatewayError(
            400,
            "invalid_request_error",
            f"Подсказка — до {MAX_HOTWORDS} символов, без символа NUL",
            param="hotwords",
        )
    # точка в конце превращает подсказку в законченную фразу: если запись с неё же и начинается,
    # Whisper считает эти слова уже сказанными и пропускает их
    return text.rstrip(" .,;…") or None


def _not_ready() -> GatewayError:
    return GatewayError(409, "transcription_not_ready", "Распознавание ещё не готово")


async def _result_json(store: TranscriptionStore, record: TranscriptionRecord) -> Response:
    """`verbose_json` с разметкой спикеров и состоянием правки."""
    # счётчик читается до текста: правка между чтениями даст клиенту старый `revision` и 409,
    # а не право затереть текст, которого он не видел
    state: EditState | None = await store.get_edit_state(record.id)
    result = await store.get_result(record.id) if record.status == "done" else None
    if state is None or result is None:
        raise _not_ready()
    body = verbose_body(result, include_words=result.words is not None)
    speakers = await store.get_speakers(record.id)
    if speakers is not None:
        body["speakers"] = speakers_json(speakers)
    body["revision"] = state.revision
    body["edited"] = state.edited
    return JSONResponse(body)


Store = Annotated[TranscriptionStore, Depends(get_store)]
Service = Annotated[TranscriptionService, Depends(get_service)]


@router.post("/transcriptions", status_code=202)
async def create(
    file: Annotated[UploadFile, File()],
    registry: Annotated[ModelRegistry, Depends(get_registry)],
    manager: Annotated[ModelManager, Depends(get_manager)],
    service: Service,
    store: Store,
    model: Annotated[str, Form()] = "",
    language: Annotated[str | None, Form()] = None,
    prompt: Annotated[str | None, Form()] = None,
    temperature: Annotated[float, Form()] = 0.0,
    title: Annotated[str | None, Form()] = None,
    diarize: Annotated[bool, Form()] = False,
    num_speakers: Annotated[int | None, Form()] = None,
    hotwords: Annotated[str | None, Form()] = None,
) -> dict[str, object]:
    # слова нужны UI всегда: подсветка, перемотка, а дальше — разметка спикеров
    params = prepare_params(
        registry,
        manager,
        model=model,
        language=language,
        prompt=prompt,
        temperature=temperature,
        word_timestamps=True,
        hotwords=_hotwords(hotwords),
    )
    clean_title = (title or "").strip()[:MAX_TITLE] or None
    diarization = DiarizationOptions(num_speakers=_num_speakers(num_speakers)) if diarize else None
    record = await service.submit(file, params, title=clean_title, diarization=diarization)
    return await _json(service, store, record)


@router.get("/transcriptions")
async def list_transcriptions(
    service: Service,
    store: Store,
    q: str | None = None,
    status: str | None = None,
    limit: Annotated[int, Query(ge=1, le=MAX_LIMIT)] = DEFAULT_LIMIT,
    before: str | None = None,
) -> dict[str, object]:
    if status is not None and not is_status(status):
        raise GatewayError(
            400, "invalid_request_error", f"Неизвестный статус '{status}'", param="status"
        )
    query = ListQuery(
        q=(q or "").strip() or None,
        status=status if status is not None and is_status(status) else None,
        limit=limit,
        before=decode_cursor(before) if before else None,
    )
    page = await store.list(query)
    data = []
    for item in page.items:
        record = item.record
        position = await store.queue_position(record.id) if record.status == "queued" else None
        data.append(
            transcription_json(
                record,
                progress=service.progress(record),
                queue_position=position,
                snippet=item.snippet,
                diarization_progress=service.diarization_progress(record),
            )
        )
    return {"data": data, "next": encode_cursor(page.next) if page.next else None}


@router.get("/transcriptions/{tid}")
async def get_transcription(tid: str, service: Service, store: Store) -> dict[str, object]:
    return await _json(service, store, await _record(store, tid))


@router.get("/transcriptions/{tid}/partial")
async def get_partial(
    tid: str, service: Service, store: Store, after: Annotated[int, Query(ge=0)] = 0
) -> dict[str, object]:
    """Текст, распознанный к этому моменту; `after` — сколько сегментов уже получено."""
    segments = service.partial(await _record(store, tid), after)
    return {
        "segments": [
            {"id": after + i, "start": s.start, "end": s.end, "text": s.text}
            for i, s in enumerate(segments)
        ]
    }


@router.get("/transcriptions/{tid}/result")
async def get_result(tid: str, store: Store, format: str = "verbose_json") -> Response:
    if not is_response_format(format):
        raise GatewayError(
            400, "invalid_request_error", f"Неподдерживаемый формат '{format}'", param="format"
        )
    record = await _record(store, tid)
    if format == "verbose_json":
        return await _result_json(store, record)
    result = await store.get_result(record.id) if record.status == "done" else None
    if result is None:
        raise _not_ready()
    return render(result, format)


class ResultEdit(BaseModel):
    """Правка строки: `words` — полуинтервал слов, `segment` — у записи без слов."""

    revision: int = Field(ge=0)
    text: str
    words: tuple[int, int] | None = None
    segment: int | None = None


def _bad_edit(param: str, message: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param=param)


def _edit_target(edit: ResultEdit) -> EditTarget:
    if (edit.words is None) == (edit.segment is None):
        raise _bad_edit("words", "Нужно ровно одно из полей: words или segment")
    if edit.words is not None:
        return WordRange(*edit.words)
    assert edit.segment is not None
    return SegmentRef(edit.segment)


@router.patch("/transcriptions/{tid}/result")
async def edit_result(tid: str, edit: ResultEdit, store: Store) -> Response:
    """Правка строки расшифровки (этап 8); ответ — результат целиком."""
    target = _edit_target(edit)
    if len(edit.text) > MAX_EDIT_TEXT or "\x00" in edit.text:
        raise _bad_edit("text", f"Текст — до {MAX_EDIT_TEXT} символов, без символа NUL")
    record = await _record(store, tid)
    try:
        saved = await store.edit_result(record.id, edit.revision, target, edit.text)
    except ValueError as exc:
        param = "words" if edit.words is not None else "segment"
        raise _bad_edit(param, str(exc)) from exc
    if not saved:
        raise _not_ready()
    return await _result_json(store, record)


class ResultReset(BaseModel):
    revision: int = Field(ge=0)


@router.post("/transcriptions/{tid}/result/reset")
async def reset_result(tid: str, reset: ResultReset, store: Store) -> Response:
    """Возврат к распознанному тексту."""
    record = await _record(store, tid)
    if not await store.reset_result(record.id, reset.revision):
        raise _not_ready()
    return await _result_json(store, record)


@router.get("/transcriptions/{tid}/audio")
async def get_audio(tid: str, service: Service, store: Store) -> Response:
    record = await _record(store, tid)
    path = None if record.audio_path is None else service.files.resolve(record.audio_path)
    if path is None or not path.exists():
        raise GatewayError(404, "audio_not_found", "Аудио для этой записи нет")
    # FileResponse отвечает на Range (206) — перемотка во внешних плеерах
    return FileResponse(path, media_type="audio/webm")


class TitlePatch(BaseModel):
    title: str


@router.patch("/transcriptions/{tid}")
async def rename(tid: str, patch: TitlePatch, service: Service, store: Store) -> dict[str, object]:
    title = patch.title.strip()
    if not title or len(title) > MAX_TITLE:
        raise GatewayError(
            400,
            "invalid_request_error",
            f"Название — от 1 до {MAX_TITLE} символов",
            param="title",
        )
    record = await store.rename(_parse_id(tid), title)
    if record is None:
        raise transcription_not_found(tid)
    return await _json(service, store, record)


@router.post("/transcriptions/{tid}/cancel")
async def cancel(tid: str, service: Service, store: Store) -> dict[str, object]:
    return await _json(service, store, await service.cancel(_parse_id(tid)))


@router.post("/transcriptions/{tid}/retry")
async def retry(tid: str, service: Service, store: Store) -> dict[str, object]:
    return await _json(service, store, await service.retry(_parse_id(tid)))


@router.delete("/transcriptions/{tid}", status_code=204)
async def delete(tid: str, service: Service) -> Response:
    await service.delete(_parse_id(tid))
    return Response(status_code=204)


class DiarizeRequest(BaseModel):
    num_speakers: int | None = None


@router.post("/transcriptions/{tid}/diarize", status_code=202)
async def diarize(
    tid: str, service: Service, store: Store, request: DiarizeRequest | None = None
) -> dict[str, object]:
    """Разметка спикеров готовой записи (или повторная) — в очередь воркера."""
    num = _num_speakers(request.num_speakers if request is not None else None)
    record = await service.request_diarization(_parse_id(tid), DiarizationOptions(num))
    return await _json(service, store, record)


class SpeakerNamesPatch(BaseModel):
    names: dict[str, str] = Field(max_length=100)


def _speakers_body(speakers: Speakers) -> dict[str, object]:
    return speakers_json(speakers)


@router.patch("/transcriptions/{tid}/speakers")
async def rename_speakers(
    tid: str, patch: SpeakerNamesPatch, service: Service
) -> dict[str, object]:
    return _speakers_body(await service.rename_speakers(_parse_id(tid), patch.names))


@router.delete("/transcriptions/{tid}/speakers", status_code=204)
async def clear_speakers(tid: str, service: Service) -> Response:
    await service.clear_speakers(_parse_id(tid))
    return Response(status_code=204)
