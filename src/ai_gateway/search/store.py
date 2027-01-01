"""Индекс поиска в PostgreSQL: какие источники устарели, фрагменты и векторы (этап 11).

Отпечаток источника читается **до** его содержимого. Если источник изменили во время индексации,
под старым отпечатком окажется более новый текст — он снова будет признан устаревшим; старый текст
под новым отпечатком остаться не может.
"""

import uuid
from collections.abc import Collection, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from sqlalchemy import (
    ARRAY,
    BigInteger,
    ColumnElement,
    Select,
    SQLColumnExpression,
    Text,
    and_,
    any_,
    case,
    cast,
    delete,
    func,
    literal,
    literal_column,
    or_,
    select,
    tuple_,
    union_all,
)
from sqlalchemy.dialects.postgresql import REGCONFIG, TSQUERY
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import defer

from ai_gateway.db.models import (
    ConversationRow,
    DocumentRow,
    KnowledgePageRow,
    SearchChunkRow,
    SearchSourceRow,
    TranscriptionResultRow,
    TranscriptionRow,
)
from ai_gateway.db.session import session_scope
from ai_gateway.search.chunks import Chunk
from ai_gateway.search.ranking import ChunkKey
from ai_gateway.search.vectors import pack

# материалы архива: их раскладывают по проектам и открывают агентам
MaterialKind = Literal["transcription", "document", "conversation"]
# ещё и принятые страницы базы знаний (этап 18)
SourceKind = Literal["transcription", "document", "conversation", "knowledge"]
# изменилось деление на фрагменты — увеличить: весь архив проиндексируется заново
INDEX_VERSION = 1


@dataclass(frozen=True, slots=True)
class StaleSource:
    kind: SourceKind
    id: uuid.UUID
    title: str
    fingerprint: str
    # текст уже в индексе, не хватает только векторов этой модели
    known: bool


@dataclass(frozen=True, slots=True)
class FailedSource:
    kind: SourceKind
    id: uuid.UUID
    title: str
    message: str


@dataclass(frozen=True, slots=True)
class IndexStatus:
    total: int
    indexed: int
    chunks: int
    failed: list[FailedSource]


@dataclass(frozen=True, slots=True)
class VectorSource:
    """Источник с векторами модели; `version` меняется при каждой индексации."""

    source_id: int
    kind: SourceKind
    version: datetime


@dataclass(frozen=True, slots=True)
class VectorRow:
    source_id: int
    position: int
    vector: bytes


@dataclass(frozen=True, slots=True)
class FoundChunk:
    kind: SourceKind
    id: uuid.UUID
    title: str
    created_at: datetime
    chunk: Chunk


class SearchStore(Protocol):
    """Индекс поиска; ошибки соединения с БД — 503 `database_unavailable`."""

    async def stale(
        self, *, model: str | None, quiet_before: datetime, retry_before: datetime, limit: int
    ) -> list[StaleSource]:
        """Новые и изменённые источники: сначала записи, затем свежие.

        `model=None` — векторы не нужны, сравниваются только тексты. Документы и диалоги,
        изменённые позже `quiet_before`, ждут; неудачные — если пробовали раньше `retry_before`.
        """
        ...

    async def replace(
        self,
        source: StaleSource,
        *,
        model: str | None,
        chunks: Sequence[Chunk],
        vectors: Sequence[Sequence[float]] | None,
        at: datetime,
        error: str | None = None,
    ) -> bool:
        """Заменяет фрагменты источника целиком; источник уже удалён — `False`."""
        ...

    async def status(self, model: str | None) -> IndexStatus: ...

    async def is_current(self, kind: SourceKind, sid: uuid.UUID) -> bool:
        """Нынешний текст источника уже находится поиском, хотя бы по словам."""
        ...

    async def words(
        self,
        query: str,
        kinds: Collection[SourceKind] | None,
        limit: int,
        sources: Collection[int] | None = None,
    ) -> list[ChunkKey]:
        """Фрагменты хотя бы с одним словом запроса, лучшие — первыми.

        `sources` — искать только в этих источниках.
        """
        ...

    async def vector_sources(self, model: str) -> list[VectorSource]: ...
    async def vectors(self, source_ids: Sequence[int]) -> list[VectorRow]: ...
    async def chunks(self, keys: Sequence[ChunkKey]) -> dict[ChunkKey, FoundChunk]: ...


KINDS: tuple[SourceKind, ...] = ("transcription", "document", "conversation", "knowledge")


def _kind(value: object) -> SourceKind:
    for kind in KINDS:
        if kind == value:
            return kind
    raise ValueError(f"неизвестный вид источника: {value}")


def _fingerprint(*parts: SQLColumnExpression[str]) -> ColumnElement[str]:
    return func.concat_ws("|", literal(str(INDEX_VERSION)), *parts)


def _sources() -> Select[tuple[str, uuid.UUID, str, str, datetime]]:
    """Всё, что должно быть в индексе, с отпечатком."""
    # xmin меняется при любой записи строки: правке текста, разметке, именах спикеров; читать
    # ради отпечатка сам JSON разметки каждые полминуты было бы дорого
    result_version = cast(literal_column("transcription_results.xmin"), Text)
    records = (
        select(
            literal("transcription").label("kind"),
            TranscriptionRow.id.label("id"),
            TranscriptionRow.title.label("title"),
            _fingerprint(result_version, TranscriptionRow.title).label("fingerprint"),
            func.coalesce(TranscriptionRow.finished_at, TranscriptionRow.created_at).label("at"),
        )
        .join(TranscriptionResultRow)
        .where(TranscriptionRow.status == "done")
    )
    documents = select(
        literal("document"),
        DocumentRow.id,
        DocumentRow.title,
        _fingerprint(cast(DocumentRow.revision, Text), DocumentRow.format, DocumentRow.title),
        DocumentRow.updated_at,
    )
    # вопросы к документам, записям и архиву пересказывают источник — ищем сам источник
    dialogs = select(
        literal("conversation"),
        ConversationRow.id,
        ConversationRow.title,
        _fingerprint(cast(ConversationRow.revision, Text), ConversationRow.title),
        ConversationRow.updated_at,
    ).where(ConversationRow.context.is_(None))
    pages = select(
        literal("knowledge"),
        KnowledgePageRow.id,
        KnowledgePageRow.title,
        _fingerprint(cast(KnowledgePageRow.revision, Text), KnowledgePageRow.title),
        KnowledgePageRow.updated_at,
    )
    every = union_all(records, documents, dialogs, pages).subquery("every")
    return select(every.c.kind, every.c.id, every.c.title, every.c.fingerprint, every.c.at)


class SqlSearchStore:
    """`SearchStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def stale(
        self, *, model: str | None, quiet_before: datetime, retry_before: datetime, limit: int
    ) -> list[StaleSource]:
        every, row = _sources().subquery("e"), SearchSourceRow
        same = row.fingerprint == every.c.fingerprint
        conditions = [
            row.id.is_(None),
            row.fingerprint != every.c.fingerprint,
            and_(row.error.is_not(None), row.indexed_at < retry_before),
        ]
        if model is not None:
            conditions.append(row.model.is_distinct_from(model))
        statement = (
            select(every.c.kind, every.c.id, every.c.title, every.c.fingerprint, same)
            .outerjoin(row, _own(row) == every.c.id)
            .where(
                or_(*conditions),
                # автосохранение — только у документов и диалогов
                or_(every.c.kind.in_(("transcription", "knowledge")), every.c.at <= quiet_before),
            )
            .order_by((every.c.kind == "transcription").desc(), every.c.at.desc(), every.c.id)
            .limit(limit)
        )
        async with self._session() as session:
            rows = (await session.execute(statement)).all()
        return [
            StaleSource(_kind(kind), sid, title, fingerprint, known=bool(known))
            for kind, sid, title, fingerprint, known in rows
        ]

    async def replace(
        self,
        source: StaleSource,
        *,
        model: str | None,
        chunks: Sequence[Chunk],
        vectors: Sequence[Sequence[float]] | None,
        at: datetime,
        error: str | None = None,
    ) -> bool:
        packed = [None] * len(chunks) if vectors is None else [pack(v) for v in vectors]
        try:
            async with self._session() as session:
                row = await session.scalar(
                    select(SearchSourceRow).where(_own(SearchSourceRow) == source.id)
                )
                if row is None:
                    row = SearchSourceRow(
                        transcription_id=source.id if source.kind == "transcription" else None,
                        document_id=source.id if source.kind == "document" else None,
                        conversation_id=source.id if source.kind == "conversation" else None,
                        knowledge_id=source.id if source.kind == "knowledge" else None,
                    )
                    session.add(row)
                row.fingerprint, row.model = source.fingerprint, model
                row.error, row.indexed_at = error, at
                await session.flush()
                await session.execute(
                    delete(SearchChunkRow).where(SearchChunkRow.source_id == row.id)
                )
                session.add_all(
                    SearchChunkRow(
                        source_id=row.id,
                        position=position,
                        text=chunk.text,
                        caption=chunk.caption,
                        vector=vector,
                        start_at=chunk.start_at,
                        end_at=chunk.end_at,
                        char_start=chunk.char_start,
                        char_end=chunk.char_end,
                        message=chunk.message,
                        speakers=list(chunk.speakers),
                    )
                    for position, (chunk, vector) in enumerate(zip(chunks, packed, strict=True))
                )
        except IntegrityError:
            # внешний ключ: источник удалили, пока считались векторы
            return False
        return True

    async def status(self, model: str | None) -> IndexStatus:
        every, row = _sources().subquery("e"), SearchSourceRow
        ready = and_(row.fingerprint == every.c.fingerprint, row.error.is_(None))
        if model is not None:
            ready = and_(ready, row.model == model)
        joined = select(every).outerjoin(row, _own(row) == every.c.id)
        async with self._session() as session:
            total, indexed = (
                await session.execute(
                    joined.with_only_columns(func.count(), func.count().filter(ready))
                )
            ).one()
            failed = await session.execute(
                joined.with_only_columns(every.c.kind, every.c.id, every.c.title, row.error)
                .where(row.error.is_not(None))
                .order_by(every.c.at.desc())
            )
            chunks = await session.scalar(select(func.count()).select_from(SearchChunkRow))
            return IndexStatus(
                total=total,
                indexed=indexed,
                chunks=chunks or 0,
                failed=[FailedSource(_kind(k), sid, t, str(e)) for k, sid, t, e in failed],
            )

    async def is_current(self, kind: SourceKind, sid: uuid.UUID) -> bool:
        every, row = _sources().subquery("e"), SearchSourceRow
        statement = (
            select(row.id)
            .join(every, _own(row) == every.c.id)
            .where(
                every.c.kind == kind,
                every.c.id == sid,
                row.fingerprint == every.c.fingerprint,
                row.error.is_(None),
            )
        )
        async with self._session() as session:
            return await session.scalar(statement) is not None

    async def words(
        self,
        query: str,
        kinds: Collection[SourceKind] | None,
        limit: int,
        sources: Collection[int] | None = None,
    ) -> list[ChunkKey]:
        # «или» вместо «и»: в вопросе всегда есть слова, которых нет в нужном месте. Лексемы
        # уже экранированы plainto_tsquery, а « & » внутри лексемы не бывает
        every_word = cast(func.plainto_tsquery(cast("russian", REGCONFIG), query), Text)
        any_word = cast(func.replace(every_word, " & ", " | "), TSQUERY)
        row = SearchChunkRow
        statement = (
            select(row.source_id, row.position)
            .where(row.search.op("@@")(any_word))
            .order_by(func.ts_rank(row.search, any_word).desc(), row.source_id, row.position)
            .limit(limit)
        )
        if kinds is not None:
            statement = statement.join(SearchSourceRow).where(_source_kind().in_(kinds))
        if sources is not None:
            ids = cast(list(sources), ARRAY(BigInteger))
            statement = statement.where(row.source_id == any_(ids))
        async with self._session() as session:
            return [(sid, position) for sid, position in await session.execute(statement)]

    async def vector_sources(self, model: str) -> list[VectorSource]:
        row = SearchSourceRow
        async with self._session() as session:
            rows = await session.execute(
                select(row.id, _source_kind(), row.indexed_at).where(
                    row.model == model, row.error.is_(None)
                )
            )
            return [VectorSource(sid, _kind(kind), version) for sid, kind, version in rows]

    async def vectors(self, source_ids: Sequence[int]) -> list[VectorRow]:
        row = SearchChunkRow
        async with self._session() as session:
            rows = await session.execute(
                select(row.source_id, row.position, row.vector)
                .where(row.source_id == any_(cast(list(source_ids), ARRAY(BigInteger))))
                .order_by(row.source_id, row.position)
            )
            return [VectorRow(sid, position, raw) for sid, position, raw in rows if raw is not None]

    async def chunks(self, keys: Sequence[ChunkKey]) -> dict[ChunkKey, FoundChunk]:
        row, source = SearchChunkRow, SearchSourceRow
        statement = (
            select(
                row,
                _source_kind(),
                _own(source),
                func.coalesce(
                    TranscriptionRow.title,
                    DocumentRow.title,
                    ConversationRow.title,
                    KnowledgePageRow.title,
                ),
                func.coalesce(
                    TranscriptionRow.created_at,
                    DocumentRow.created_at,
                    ConversationRow.created_at,
                    KnowledgePageRow.created_at,
                ),
            )
            .join(source, source.id == row.source_id)
            .outerjoin(TranscriptionRow, TranscriptionRow.id == source.transcription_id)
            .outerjoin(DocumentRow, DocumentRow.id == source.document_id)
            .outerjoin(ConversationRow, ConversationRow.id == source.conversation_id)
            .outerjoin(KnowledgePageRow, KnowledgePageRow.id == source.knowledge_id)
            .where(tuple_(row.source_id, row.position).in_(list(keys)))
            .options(defer(row.vector), defer(row.search))
        )
        async with self._session() as session:
            rows = (await session.execute(statement)).all()
        return {
            (c.source_id, c.position): FoundChunk(
                kind=_kind(kind),
                id=sid,
                title=title,
                created_at=created_at,
                chunk=Chunk(
                    text=c.text,
                    caption=c.caption,
                    start_at=c.start_at,
                    end_at=c.end_at,
                    char_start=c.char_start,
                    char_end=c.char_end,
                    message=c.message,
                    speakers=tuple(c.speakers),
                ),
            )
            for c, kind, sid, title, created_at in rows
        }


def _source_kind() -> ColumnElement[str]:
    row = SearchSourceRow
    return case(
        (row.transcription_id.is_not(None), "transcription"),
        (row.document_id.is_not(None), "document"),
        (row.knowledge_id.is_not(None), "knowledge"),
        else_="conversation",
    )


def _own(row: type[SearchSourceRow]) -> ColumnElement[uuid.UUID]:
    """Чей это индекс: заполнено ровно одно из четырёх (`ck_search_sources_one`)."""
    return func.coalesce(
        row.transcription_id, row.document_id, row.conversation_id, row.knowledge_id
    )
