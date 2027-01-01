"""Хранилище распознаваний: протокол, записи и реализация на SQLAlchemy (PostgreSQL).

ORM-строки наружу не выходят — только frozen dataclass'ы. Переходы статусов — условные
`UPDATE … WHERE status IN (…)`: поздний `finish` не воскресит удалённую или отменённую запись.
"""

import asyncio
import uuid
from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Literal, Protocol, TypeGuard, get_args

from sqlalchemy import case, cast, delete, func, literal, or_, select, text, tuple_, update
from sqlalchemy.dialects.postgresql import REGCONFIG
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.actions import leave_to_project, rename_owners
from ai_gateway.backends.base import DiarizationOptions, Segment, TranscriptionResult, Word
from ai_gateway.db.models import TranscriptionResultRow, TranscriptionRow
from ai_gateway.db.session import SNIPPET_OPTIONS, decode_position, encode_position, session_scope
from ai_gateway.diarization import (
    DIARIZATION_ACTIVE,
    Diarization,
    Speakers,
    is_diarization_status,
    renamed,
    speakers_from_json,
    speakers_json,
)
from ai_gateway.edits import EditTarget, apply_edit, join_segments
from ai_gateway.errors import invalid_state, transcription_conflict

Status = Literal["queued", "running", "done", "failed", "cancelled"]
Source = Literal["ui", "api"]
STATUSES: tuple[Status, ...] = get_args(Status)
ACTIVE: tuple[Status, ...] = ("queued", "running")
DEFAULT_LIMIT = 30
MAX_LIMIT = 100


def is_status(value: str) -> TypeGuard[Status]:
    return value in STATUSES


@dataclass(frozen=True, slots=True)
class TranscriptionParams:
    """Параметры распознавания; `model` — имя после `registry.resolve`, не алиас."""

    model: str
    language: str | None
    prompt: str | None
    temperature: float
    word_timestamps: bool
    hotwords: str | None = None


@dataclass(frozen=True, slots=True)
class EditState:
    """Правка текста: счётчик записей и отличается ли текст от распознанного."""

    revision: int
    edited: bool


@dataclass(frozen=True, slots=True)
class NewTranscription:
    id: uuid.UUID
    status: Literal["queued", "running"]
    source: Source
    title: str
    filename: str
    params: TranscriptionParams
    upload_path: str
    # разметка спикеров сразу после распознавания (галочка при загрузке)
    diarization: DiarizationOptions | None = None


@dataclass(frozen=True, slots=True)
class TranscriptionRecord:
    """Запись без результата (сегменты и слова — `get_result`)."""

    id: uuid.UUID
    status: Status
    source: Source
    title: str
    filename: str
    params: TranscriptionParams
    upload_path: str | None
    audio_path: str | None
    audio_bytes: int | None
    language: str | None
    duration: float | None
    text: str | None
    error_code: str | None
    error_message: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    diarization: Diarization | None = None


ClaimKind = Literal["transcription", "diarization"]


@dataclass(frozen=True, slots=True)
class Claim:
    """Работа для воркера: распознавание или разметка спикеров готовой записи."""

    kind: ClaimKind
    record: TranscriptionRecord


@dataclass(frozen=True, slots=True)
class Cursor:
    """Позиция в истории: записи строго старше (`created_at`, `id`)."""

    created_at: datetime
    id: uuid.UUID


def encode_cursor(cursor: Cursor) -> str:
    return encode_position(cursor.created_at, cursor.id)


def decode_cursor(value: str) -> Cursor:
    """Курсор из `?before=`; битый — 400 с `param="before"`."""
    created_at, tid = decode_position(value)
    return Cursor(created_at=created_at, id=tid)


@dataclass(frozen=True, slots=True)
class ListQuery:
    q: str | None = None
    status: Status | None = None
    limit: int = DEFAULT_LIMIT
    before: Cursor | None = None


@dataclass(frozen=True, slots=True)
class ListItem:
    record: TranscriptionRecord
    # фрагмент текста с выделенными «совпадениями» — только при поиске
    snippet: str | None = None


@dataclass(frozen=True, slots=True)
class Page:
    items: list[ListItem]
    next: Cursor | None


class TranscriptionStore(Protocol):
    """Состояние очереди и история; все методы асинхронные."""

    async def create(self, new: NewTranscription) -> TranscriptionRecord: ...
    async def get(self, tid: uuid.UUID) -> TranscriptionRecord | None: ...
    async def get_result(self, tid: uuid.UUID) -> TranscriptionResult | None: ...
    async def list(self, query: ListQuery) -> Page: ...
    async def claim_next(self) -> TranscriptionRecord | None: ...
    async def finish(
        self,
        tid: uuid.UUID,
        result: TranscriptionResult,
        audio_path: str | None,
        audio_bytes: int | None,
    ) -> None: ...
    async def fail(
        self, tid: uuid.UUID, code: str, message: str, *, keep_upload: bool = True
    ) -> None: ...
    async def cancel(self, tid: uuid.UUID, *, keep_upload: bool = True) -> None: ...
    async def requeue(self, tid: uuid.UUID) -> TranscriptionRecord | None: ...
    async def requeue_running(self) -> int: ...
    async def rename(self, tid: uuid.UUID, title: str) -> TranscriptionRecord | None: ...
    async def delete(self, tid: uuid.UUID) -> TranscriptionRecord | None: ...
    async def queue_position(self, tid: uuid.UUID) -> int | None: ...
    # разметка спикеров (этап 7)
    async def claim_diarization(self) -> TranscriptionRecord | None: ...
    async def claim_work(self) -> Claim | None: ...
    async def request_diarization(
        self, tid: uuid.UUID, options: DiarizationOptions
    ) -> TranscriptionRecord | None: ...
    async def finish_diarization(self, tid: uuid.UUID, speakers: Speakers) -> None: ...
    async def fail_diarization(self, tid: uuid.UUID, message: str) -> None: ...
    async def cancel_diarization(self, tid: uuid.UUID) -> None: ...
    async def get_speakers(self, tid: uuid.UUID) -> Speakers | None: ...
    async def save_speakers(self, tid: uuid.UUID, speakers: Speakers) -> bool: ...
    async def clear_speakers(self, tid: uuid.UUID) -> bool: ...
    # правка текста (этап 8)
    async def get_edit_state(self, tid: uuid.UUID) -> EditState | None: ...
    async def edit_result(
        self, tid: uuid.UUID, revision: int, target: EditTarget, text: str
    ) -> bool: ...
    async def reset_result(self, tid: uuid.UUID, revision: int) -> bool: ...
    async def counts(self) -> dict[Status, int]: ...
    async def file_paths(self) -> set[str]: ...
    async def ping(self) -> bool: ...


# --- JSON ⇄ dataclass'ы результата ------------------------------------------------------


def options_json(params: TranscriptionParams) -> dict[str, object]:
    return {
        "language": params.language,
        "prompt": params.prompt,
        "temperature": params.temperature,
        "word_timestamps": params.word_timestamps,
        "hotwords": params.hotwords,
    }


def _str_or_none(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _number(data: dict[str, object], key: str) -> float:
    value = data.get(key)
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise ValueError(f"поле {key} не число")
    return float(value)


def params_from_json(model: str, data: dict[str, object]) -> TranscriptionParams:
    temperature = data.get("temperature")
    return TranscriptionParams(
        model=model,
        language=_str_or_none(data.get("language")),
        prompt=_str_or_none(data.get("prompt")),
        temperature=float(temperature) if isinstance(temperature, int | float) else 0.0,
        word_timestamps=data.get("word_timestamps") is True,
        # нет ключа — запись до этапа 8
        hotwords=_str_or_none(data.get("hotwords")),
    )


def segment_from_json(data: dict[str, object]) -> Segment:
    tokens = data.get("tokens")
    return Segment(
        id=int(_number(data, "id")),
        start=_number(data, "start"),
        end=_number(data, "end"),
        text=str(data.get("text", "")),
        avg_logprob=_number(data, "avg_logprob"),
        compression_ratio=_number(data, "compression_ratio"),
        no_speech_prob=_number(data, "no_speech_prob"),
        temperature=_number(data, "temperature"),
        seek=int(_number(data, "seek")),
        tokens=[int(t) for t in tokens if isinstance(t, int)] if isinstance(tokens, list) else [],
    )


def word_from_json(data: dict[str, object]) -> Word:
    return Word(
        word=str(data.get("word", "")), start=_number(data, "start"), end=_number(data, "end")
    )


def _segments_from(value: object) -> list[Segment]:
    return [segment_from_json(s) for s in value] if isinstance(value, list) else []


def _words_from(value: object) -> list[Word] | None:
    return [word_from_json(w) for w in value] if isinstance(value, list) else None


def _result(row: TranscriptionRow, result: TranscriptionResultRow) -> TranscriptionResult:
    return TranscriptionResult(
        text=row.text or "",
        language=row.language or "",
        duration=row.duration or 0.0,
        segments=_segments_from(result.segments),
        words=_words_from(result.words),
    )


def diarization_options_json(options: DiarizationOptions) -> dict[str, object]:
    return {"num_speakers": options.num_speakers}


def diarization_options_from_json(data: dict[str, object] | None) -> DiarizationOptions:
    value = (data or {}).get("num_speakers")
    return DiarizationOptions(
        num_speakers=value if isinstance(value, int) and not isinstance(value, bool) else None
    )


def _diarization(row: TranscriptionRow) -> Diarization | None:
    status = row.diarization_status
    if status is None:
        return None
    if not is_diarization_status(status):
        raise ValueError(f"Некорректный статус разметки {row.id}: {status}")
    return Diarization(
        status=status,
        error=row.diarization_error,
        num_speakers=diarization_options_from_json(row.diarization_options).num_speakers,
        speakers=row.diarization_speakers,
    )


def _record(row: TranscriptionRow) -> TranscriptionRecord:
    status, source = row.status, row.source
    if not is_status(status) or source not in ("ui", "api"):
        raise ValueError(f"Некорректная запись {row.id}: {status}/{source}")
    return TranscriptionRecord(
        id=row.id,
        status=status,
        source="ui" if source == "ui" else "api",
        title=row.title,
        filename=row.filename,
        params=params_from_json(row.model, row.options),
        upload_path=row.upload_path,
        audio_path=row.audio_path,
        audio_bytes=row.audio_bytes,
        language=row.language,
        duration=row.duration,
        text=row.text,
        error_code=row.error_code,
        error_message=row.error_message,
        created_at=row.created_at,
        started_at=row.started_at,
        finished_at=row.finished_at,
        diarization=_diarization(row),
    )


# --- SQL -------------------------------------------------------------------------------


# снятая разметка лежит как JSON `null`, а не SQL NULL — `IS NOT NULL` её не отличает
_HAS_SPEAKERS = func.jsonb_typeof(TranscriptionResultRow.speakers) == "object"


async def _lock(session: AsyncSession, tid: uuid.UUID) -> None:
    """Занимает запись до конца транзакции. Первым делом — у всех, кто меняет ещё и её задачи:
    иначе двое могут ждать друг друга."""
    own = select(TranscriptionRow.id).where(TranscriptionRow.id == tid)
    await session.execute(own.with_for_update())


class SqlTranscriptionStore:
    """`TranscriptionStore` на PostgreSQL; ошибки соединения → 503 `database_unavailable`."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def create(self, new: NewTranscription) -> TranscriptionRecord:
        async with self._session() as session:
            row = TranscriptionRow(
                id=new.id,
                status=new.status,
                source=new.source,
                title=new.title,
                filename=new.filename,
                model=new.params.model,
                options=options_json(new.params),
                upload_path=new.upload_path,
                started_at=datetime.now(UTC) if new.status == "running" else None,
            )
            if new.diarization is not None:
                # в очередь сразу за своим распознаванием: время запроса = время создания
                row.diarization_status = "queued"
                row.diarization_options = diarization_options_json(new.diarization)
                row.diarization_requested_at = func.now()
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return _record(row)

    async def get(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        async with self._session() as session:
            row = await session.get(TranscriptionRow, tid)
            return None if row is None else _record(row)

    async def get_result(self, tid: uuid.UUID) -> TranscriptionResult | None:
        async with self._session() as session:
            found = (
                await session.execute(
                    select(TranscriptionRow, TranscriptionResultRow)
                    .join(TranscriptionResultRow)
                    .where(TranscriptionRow.id == tid)
                )
            ).one_or_none()
            if found is None:
                return None
            row, result = found
            return _result(row, result)

    async def list(self, query: ListQuery) -> Page:
        limit = max(1, min(query.limit, MAX_LIMIT))
        russian = cast("russian", REGCONFIG)
        tsquery = func.websearch_to_tsquery(russian, query.q) if query.q else None
        snippet = (
            func.ts_headline(
                russian,
                func.coalesce(TranscriptionRow.text, ""),
                tsquery,
                literal(SNIPPET_OPTIONS),
            )
            if tsquery is not None
            else literal(None)
        )
        statement = select(TranscriptionRow, snippet).order_by(
            TranscriptionRow.created_at.desc(), TranscriptionRow.id.desc()
        )
        if tsquery is not None:
            statement = statement.where(TranscriptionRow.search.op("@@")(tsquery))
        if query.status is not None:
            statement = statement.where(TranscriptionRow.status == query.status)
        if query.before is not None:
            statement = statement.where(
                tuple_(TranscriptionRow.created_at, TranscriptionRow.id)
                < tuple_(literal(query.before.created_at), literal(query.before.id))
            )
        async with self._session() as session:
            rows = (await session.execute(statement.limit(limit + 1))).all()
        items = [
            ListItem(record=_record(row), snippet=_str_or_none(found))
            for row, found in rows[:limit]
        ]
        last = items[-1].record if items else None
        has_more = len(rows) > limit and last is not None
        return Page(
            items=items,
            next=Cursor(created_at=last.created_at, id=last.id) if has_more and last else None,
        )

    async def claim_next(self) -> TranscriptionRecord | None:
        oldest = (
            select(TranscriptionRow.id)
            .where(TranscriptionRow.status == "queued")
            .order_by(TranscriptionRow.created_at, TranscriptionRow.id)
            .limit(1)
            .with_for_update(skip_locked=True)
            .scalar_subquery()
        )
        async with self._session() as session:
            row = (
                await session.execute(
                    update(TranscriptionRow)
                    .where(TranscriptionRow.id == oldest)
                    .values(status="running", started_at=func.now())
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def finish(
        self,
        tid: uuid.UUID,
        result: TranscriptionResult,
        audio_path: str | None,
        audio_bytes: int | None,
    ) -> None:
        async with self._session() as session:
            updated = await session.execute(
                update(TranscriptionRow)
                .where(TranscriptionRow.id == tid, TranscriptionRow.status == "running")
                .values(
                    status="done",
                    upload_path=None,
                    audio_path=audio_path,
                    audio_bytes=audio_bytes,
                    language=result.language,
                    duration=result.duration,
                    text=result.text,
                    finished_at=func.now(),
                )
                .returning(TranscriptionRow.id)
            )
            if updated.scalar_one_or_none() is None:
                return
            session.add(
                TranscriptionResultRow(
                    transcription_id=tid,
                    segments=[asdict(s) for s in result.segments],
                    words=None if result.words is None else [asdict(w) for w in result.words],
                )
            )

    async def _set_final(
        self,
        tid: uuid.UUID,
        status: Status,
        code: str | None,
        message: str | None,
        *,
        keep_upload: bool,
    ) -> None:
        values: dict[str, object] = {
            "status": status,
            "error_code": code,
            "error_message": message,
            "finished_at": func.now(),
        }
        if not keep_upload:
            values["upload_path"] = None
        async with self._session() as session:
            await session.execute(
                update(TranscriptionRow)
                .where(TranscriptionRow.id == tid, TranscriptionRow.status.in_(ACTIVE))
                .values(values)
            )

    async def fail(
        self, tid: uuid.UUID, code: str, message: str, *, keep_upload: bool = True
    ) -> None:
        """`keep_upload=False` — повтор бессмыслен (битый файл, вызов SDK): путь стирается."""
        await self._set_final(tid, "failed", code, message, keep_upload=keep_upload)

    async def cancel(self, tid: uuid.UUID, *, keep_upload: bool = True) -> None:
        await self._set_final(tid, "cancelled", None, None, keep_upload=keep_upload)

    async def requeue(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        async with self._session() as session:
            row = (
                await session.execute(
                    update(TranscriptionRow)
                    .where(
                        TranscriptionRow.id == tid,
                        TranscriptionRow.status.in_(("failed", "cancelled")),
                        TranscriptionRow.upload_path.is_not(None),
                    )
                    .values(
                        status="queued",
                        error_code=None,
                        error_message=None,
                        started_at=None,
                        finished_at=None,
                    )
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def requeue_running(self) -> int:
        """Старт: прерванные рестартом распознавания и разметки — обратно в очередь."""
        async with self._session() as session:
            result = await session.execute(
                update(TranscriptionRow)
                .where(TranscriptionRow.status == "running")
                .values(status="queued", started_at=None)
                .returning(TranscriptionRow.id)
            )
            diarizations = await session.execute(
                update(TranscriptionRow)
                .where(TranscriptionRow.diarization_status == "running")
                .values(diarization_status="queued")
                .returning(TranscriptionRow.id)
            )
            return len(result.all()) + len(diarizations.all())

    async def rename(self, tid: uuid.UUID, title: str) -> TranscriptionRecord | None:
        async with self._session() as session:
            row = (
                await session.execute(
                    update(TranscriptionRow)
                    .where(TranscriptionRow.id == tid)
                    .values(title=title)
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def delete(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        async with self._session() as session:
            await _lock(session, tid)
            await leave_to_project(session, tid)
            row = (
                await session.execute(
                    delete(TranscriptionRow)
                    .where(TranscriptionRow.id == tid)
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def queue_position(self, tid: uuid.UUID) -> int | None:
        async with self._session() as session:
            row = await session.get(TranscriptionRow, tid)
            if row is None or row.status != "queued":
                return None
            ahead = await session.scalar(
                select(func.count())
                .select_from(TranscriptionRow)
                .where(
                    TranscriptionRow.status == "queued",
                    tuple_(TranscriptionRow.created_at, TranscriptionRow.id)
                    < tuple_(literal(row.created_at), literal(row.id)),
                )
            )
            return 1 + (ahead or 0)

    # --- разметка спикеров -------------------------------------------------------------

    async def claim_diarization(self) -> TranscriptionRecord | None:
        oldest = (
            select(TranscriptionRow.id)
            .where(
                TranscriptionRow.status == "done",
                TranscriptionRow.diarization_status == "queued",
            )
            .order_by(TranscriptionRow.diarization_requested_at, TranscriptionRow.id)
            .limit(1)
            .with_for_update(skip_locked=True)
            .scalar_subquery()
        )
        async with self._session() as session:
            row = (
                await session.execute(
                    update(TranscriptionRow)
                    .where(TranscriptionRow.id == oldest)
                    .values(diarization_status="running", diarization_error=None)
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def claim_work(self) -> Claim | None:
        """Самая ранняя работа из двух очередей: распознавание (по `created_at`) или разметка
        готовой записи (по времени запроса)."""
        async with self._session() as session:
            transcription = await session.scalar(
                select(func.min(TranscriptionRow.created_at)).where(
                    TranscriptionRow.status == "queued"
                )
            )
            diarization = await session.scalar(
                select(func.min(TranscriptionRow.diarization_requested_at)).where(
                    TranscriptionRow.status == "done",
                    TranscriptionRow.diarization_status == "queued",
                )
            )
        if diarization is not None and (transcription is None or diarization <= transcription):
            record = await self.claim_diarization()
            if record is not None:
                return Claim("diarization", record)
        record = await self.claim_next()
        return None if record is None else Claim("transcription", record)

    async def request_diarization(
        self, tid: uuid.UUID, options: DiarizationOptions
    ) -> TranscriptionRecord | None:
        """Разметка готовой записи; уже идущая или стоящая в очереди — `None`."""
        async with self._session() as session:
            row = (
                await session.execute(
                    update(TranscriptionRow)
                    .where(
                        TranscriptionRow.id == tid,
                        TranscriptionRow.status == "done",
                        or_(
                            TranscriptionRow.diarization_status.is_(None),
                            TranscriptionRow.diarization_status.not_in(DIARIZATION_ACTIVE),
                        ),
                    )
                    .values(
                        diarization_status="queued",
                        diarization_error=None,
                        diarization_options=diarization_options_json(options),
                        diarization_requested_at=func.now(),
                    )
                    .returning(TranscriptionRow)
                )
            ).scalar_one_or_none()
            return None if row is None else _record(row)

    async def finish_diarization(self, tid: uuid.UUID, speakers: Speakers) -> None:
        async with self._session() as session:
            updated = await session.execute(
                update(TranscriptionRow)
                .where(
                    TranscriptionRow.id == tid,
                    TranscriptionRow.diarization_status == "running",
                )
                .values(
                    diarization_status="done",
                    diarization_error=None,
                    diarization_speakers=len(speakers.labels),
                )
                .returning(TranscriptionRow.id)
            )
            if updated.scalar_one_or_none() is None:
                return
            await session.execute(
                update(TranscriptionResultRow)
                .where(TranscriptionResultRow.transcription_id == tid)
                .values(speakers=speakers_json(speakers))
            )

    async def fail_diarization(self, tid: uuid.UUID, message: str) -> None:
        async with self._session() as session:
            await session.execute(
                update(TranscriptionRow)
                .where(
                    TranscriptionRow.id == tid,
                    TranscriptionRow.diarization_status.in_(DIARIZATION_ACTIVE),
                )
                .values(diarization_status="failed", diarization_error=message)
            )

    async def cancel_diarization(self, tid: uuid.UUID) -> None:
        """Снятие разметки: прежняя разметка остаётся (`done`), иначе статуса нет."""
        has_speakers = (
            select(TranscriptionResultRow.transcription_id)
            .where(
                TranscriptionResultRow.transcription_id == tid,
                _HAS_SPEAKERS,
            )
            .exists()
        )
        async with self._session() as session:
            await session.execute(
                update(TranscriptionRow)
                .where(
                    TranscriptionRow.id == tid,
                    TranscriptionRow.diarization_status.in_(DIARIZATION_ACTIVE),
                )
                .values(
                    diarization_status=case((has_speakers, "done"), else_=None),
                    diarization_error=None,
                )
            )

    async def get_speakers(self, tid: uuid.UUID) -> Speakers | None:
        async with self._session() as session:
            data = await session.scalar(
                select(TranscriptionResultRow.speakers).where(
                    TranscriptionResultRow.transcription_id == tid
                )
            )
            return None if data is None else speakers_from_json(data)

    async def save_speakers(self, tid: uuid.UUID, speakers: Speakers) -> bool:
        """Перезапись разметки (имена спикеров) вместе с ответственными в задачах записи; записи
        без разметки — `False`."""
        async with self._session() as session:
            await _lock(session, tid)
            before = await session.scalar(
                select(TranscriptionResultRow.speakers)
                .where(TranscriptionResultRow.transcription_id == tid, _HAS_SPEAKERS)
                .with_for_update()
            )
            if before is None:
                return False
            await session.execute(
                update(TranscriptionResultRow)
                .where(TranscriptionResultRow.transcription_id == tid)
                .values(speakers=speakers_json(speakers))
            )
            await rename_owners(session, tid, renamed(speakers_from_json(before), speakers))
            return True

    async def clear_speakers(self, tid: uuid.UUID) -> bool:
        """Убирает разметку; во время разметки — `False`."""
        async with self._session() as session:
            updated = await session.execute(
                update(TranscriptionRow)
                .where(
                    TranscriptionRow.id == tid,
                    or_(
                        TranscriptionRow.diarization_status.is_(None),
                        TranscriptionRow.diarization_status.not_in(DIARIZATION_ACTIVE),
                    ),
                )
                .values(
                    diarization_status=None,
                    diarization_error=None,
                    diarization_speakers=None,
                    diarization_options=None,
                    diarization_requested_at=None,
                )
                .returning(TranscriptionRow.id)
            )
            if updated.scalar_one_or_none() is None:
                return False
            await session.execute(
                update(TranscriptionResultRow)
                .where(TranscriptionResultRow.transcription_id == tid)
                .values(speakers=None)
            )
            return True

    # --- правка текста ------------------------------------------------------------------

    async def get_edit_state(self, tid: uuid.UUID) -> EditState | None:
        async with self._session() as session:
            row = (
                await session.execute(
                    select(
                        TranscriptionResultRow.revision,
                        TranscriptionResultRow.original.is_not(None),
                    ).where(TranscriptionResultRow.transcription_id == tid)
                )
            ).one_or_none()
            return None if row is None else EditState(revision=row[0], edited=row[1])

    @staticmethod
    async def _lock_result(
        session: AsyncSession, tid: uuid.UUID, revision: int
    ) -> tuple[TranscriptionRow, TranscriptionResultRow] | None:
        """Строки записи под блокировкой: параллельная правка ждёт и видит новый `revision`."""
        result = await session.get(TranscriptionResultRow, tid, with_for_update=True)
        row = await session.get(TranscriptionRow, tid)
        if result is None or row is None:
            return None
        if result.revision != revision:
            raise transcription_conflict()
        return row, result

    async def edit_result(
        self, tid: uuid.UUID, revision: int, target: EditTarget, text: str
    ) -> bool:
        """Правка строки; записи нет — `False`, негодная цель — `ValueError` из `apply_edit`."""
        async with self._session() as session:
            found = await self._lock_result(session, tid, revision)
            if found is None:
                return False
            row, result = found
            edited = apply_edit(_result(row, result), target, text)
            if result.original is None:
                result.original = {"segments": result.segments, "words": result.words}
            result.segments = [asdict(s) for s in edited.segments]
            result.words = None if edited.words is None else [asdict(w) for w in edited.words]
            result.revision += 1
            row.text = edited.text
            return True

    async def reset_result(self, tid: uuid.UUID, revision: int) -> bool:
        """Возврат к распознанному тексту; записи нет — `False`, правок не было — 409."""
        async with self._session() as session:
            found = await self._lock_result(session, tid, revision)
            if found is None:
                return False
            row, result = found
            if result.original is None:
                raise invalid_state("Текст записи не правили")
            segments = _segments_from(result.original.get("segments"))
            words = _words_from(result.original.get("words"))
            result.segments = [asdict(s) for s in segments]
            result.words = None if words is None else [asdict(w) for w in words]
            result.original = None
            result.revision += 1
            row.text = join_segments(segments)
            return True

    async def counts(self) -> dict[Status, int]:
        async with self._session() as session:
            rows = await session.execute(
                select(TranscriptionRow.status, func.count()).group_by(TranscriptionRow.status)
            )
            return {status: count for status, count in rows if is_status(status)}

    async def file_paths(self) -> set[str]:
        async with self._session() as session:
            rows = await session.execute(
                select(TranscriptionRow.upload_path, TranscriptionRow.audio_path)
            )
            return {path for pair in rows for path in pair if path is not None}

    async def ping(self) -> bool:
        try:
            async with asyncio.timeout(2.0), self._sessions() as session:
                await session.execute(text("SELECT 1"))
        except Exception:  # любая ошибка соединения — «недоступна»
            return False
        return True
