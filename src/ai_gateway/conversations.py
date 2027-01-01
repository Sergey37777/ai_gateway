"""Диалоги чата (этап 5): записи, протокол хранилища и реализация на SQLAlchemy (PostgreSQL).

Генерация ответов идёт мимо этого модуля (`/v1/chat/completions` из браузера); UI сохраняет
готовые сообщения операцией «замена хвоста» (`replace_tail`) с проверкой `revision`.
ORM-строки наружу не выходят — только frozen dataclass'ы.
"""

import uuid
from collections.abc import Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Literal, Protocol

from sqlalchemy import ColumnElement, delete, exists, func, literal, or_, select, tuple_, union_all
from sqlalchemy import cast as cast_
from sqlalchemy.dialects.postgresql import REGCONFIG
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.db.models import (
    IMPORT_UNIQUE,
    ConversationMessageRow,
    ConversationRow,
    DocumentRow,
    KnowledgePageRow,
    TranscriptionRow,
)
from ai_gateway.db.session import SNIPPET_OPTIONS, session_scope
from ai_gateway.errors import (
    GatewayError,
    conversation_conflict,
    conversation_exists,
    conversation_not_found,
    document_not_found,
    linked_transcription_not_found,
)
from ai_gateway.reasoning import ReasoningEffort, parse_effort

AnswerStatus = Literal["done", "stopped", "error"]

MAX_TITLE = 200
DEFAULT_LIMIT = 30
MAX_LIMIT = 100
# вопрос к документу (этап 6): выделенный фрагмент и снимок контекста для модели
MAX_QUOTE = 4000
MAX_CONTEXT = 200_000
# вариантов одного сообщения вместе с показанным (этап 20)
MAX_VARIANTS = 100


@dataclass(frozen=True, slots=True)
class ChatSettings:
    """Настройки диалога; `model` по реестру не проверяется — модель могли убрать."""

    model: str
    system_prompt: str
    temperature: float | None
    max_tokens: int | None
    reasoning_effort: ReasoningEffort | None
    # искать в интернете на каждый вопрос (этап 19)
    web_search: bool = False


@dataclass(frozen=True, slots=True)
class ImagePart:
    name: str
    data_url: str


@dataclass(frozen=True, slots=True)
class Usage:
    prompt_tokens: int
    completion_tokens: int


@dataclass(frozen=True, slots=True)
class UserMessage:
    text: str
    images: tuple[ImagePart, ...]
    variants: "Variants | None" = None


@dataclass(frozen=True, slots=True)
class AssistantMessage:
    text: str
    reasoning: str
    status: AnswerStatus
    error: str | None
    usage: Usage | None
    model: str | None
    # что искали в интернете и нашли (этап 19): {queries, sources}
    web: dict[str, object] | None = None
    variants: "Variants | None" = None


Message = UserMessage | AssistantMessage


@dataclass(frozen=True, slots=True)
class Variants:
    """Другие варианты сообщения (этап 20) — каждый вместе со своим продолжением разговора.

    Показанная ветка лежит в диалоге обычными сообщениями; `index` — её место среди всех.
    """

    index: int
    others: tuple[tuple[Message, ...], ...]


@dataclass(frozen=True, slots=True)
class DocumentLink:
    """Привязка вопроса к документу; задаётся при создании и дальше не меняется."""

    id: uuid.UUID
    quote: str
    context: str


@dataclass(frozen=True, slots=True)
class TranscriptionLink:
    """Привязка вопроса к записи (этап 9); `context` — расшифровка или заметки по ней."""

    id: uuid.UUID
    context: str


@dataclass(frozen=True, slots=True)
class SearchLink:
    """Ответ по архиву (этап 11): фрагменты, которые видела модель, и где они найдены.

    Источник (`kind`, `id`, место и текст) хранится как есть: ответ переживает его удаление.
    """

    context: str
    sources: tuple[dict[str, object], ...]


@dataclass(frozen=True, slots=True)
class ImportOrigin:
    """Откуда импортирован диалог (этап 6.3): пара `source + id` уникальна, даты — исходные."""

    source: str
    id: str
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class ConversationMeta:
    id: uuid.UUID
    title: str
    settings: ChatSettings
    revision: int
    message_count: int
    created_at: datetime
    updated_at: datetime
    # вопрос к документу; у обычного диалога — None
    document_id: uuid.UUID | None = None
    quote: str | None = None
    context: str | None = None
    # вопрос к записи (этап 9); контекст — тоже в `context`
    transcription_id: uuid.UUID | None = None
    # ответ по архиву (этап 11): найденные фрагменты; контекст — тоже в `context`
    sources: tuple[dict[str, object], ...] | None = None


@dataclass(frozen=True, slots=True)
class Conversation:
    meta: ConversationMeta
    messages: tuple[Message, ...]
    # источники ответа по архиву, которых больше нет
    deleted: frozenset[uuid.UUID] = frozenset()


@dataclass(frozen=True, slots=True)
class ListQuery:
    q: str | None = None
    limit: int = DEFAULT_LIMIT
    # курсор: диалоги строго «старше» (`updated_at`, `id`)
    before: tuple[datetime, uuid.UUID] | None = None
    # ничего не задано — только обычные диалоги (вкладка «Чат»); id — вопросы этого документа или
    # записи; search — ответы по архиву
    document: uuid.UUID | None = None
    transcription: uuid.UUID | None = None
    search: bool = False


@dataclass(frozen=True, slots=True)
class ListItem:
    meta: ConversationMeta
    snippet: str | None = None


@dataclass(frozen=True, slots=True)
class Page:
    items: list[ListItem]
    next: tuple[datetime, uuid.UUID] | None


class ConversationStore(Protocol):
    """Хранилище диалогов; ошибки соединения с БД — 503 `database_unavailable`."""

    async def create(
        self,
        title: str,
        settings: ChatSettings,
        messages: Sequence[Message],
        document: DocumentLink | None = None,
        imported: ImportOrigin | None = None,
        transcription: TranscriptionLink | None = None,
        search: SearchLink | None = None,
    ) -> Conversation:
        """Нет документа или записи из привязки — 404; повтор `imported` — 409."""
        ...

    async def get(self, cid: uuid.UUID) -> Conversation | None: ...
    async def list(self, query: ListQuery) -> Page: ...
    async def update_meta(
        self,
        cid: uuid.UUID,
        *,
        title: str | None = None,
        settings: ChatSettings | None = None,
    ) -> ConversationMeta | None: ...
    async def replace_tail(
        self, cid: uuid.UUID, *, revision: int, start: int, messages: Sequence[Message]
    ) -> ConversationMeta:
        """Атомарно заменяет сообщения с позиции `start`; `revision` должен совпасть."""
        ...

    async def delete(self, cid: uuid.UUID) -> bool: ...


def from_out_of_range(count: int) -> GatewayError:
    return GatewayError(
        400,
        "invalid_request_error",
        f"Позиция from больше числа сообщений ({count})",
        param="from",
    )


# --- JSONB ------------------------------------------------------------------------------


def settings_json(settings: ChatSettings) -> dict[str, object]:
    return {
        "model": settings.model,
        "system_prompt": settings.system_prompt,
        "temperature": settings.temperature,
        "max_tokens": settings.max_tokens,
        "reasoning_effort": settings.reasoning_effort,
        "web_search": settings.web_search,
    }


def settings_from_json(data: dict[str, object]) -> ChatSettings:
    """Настройки из JSONB; неизвестное или битое значение — «не задано»."""
    temperature = data.get("temperature")
    max_tokens = data.get("max_tokens")
    return ChatSettings(
        model=str(data.get("model", "")),
        system_prompt=str(data.get("system_prompt", "")),
        temperature=float(temperature) if isinstance(temperature, int | float) else None,
        max_tokens=max_tokens if isinstance(max_tokens, int) else None,
        reasoning_effort=parse_effort(data.get("reasoning_effort")),
        web_search=data.get("web_search") is True,
    )


def _int(data: dict[str, object], key: str) -> int:
    value = data.get(key)
    return value if isinstance(value, int) else 0


def _answer_status(value: str | None) -> AnswerStatus:
    if value == "stopped":
        return "stopped"
    return "error" if value == "error" else "done"


def _images_json(images: Sequence[ImagePart]) -> list[dict[str, object]]:
    return [{"name": i.name, "data_url": i.data_url} for i in images]


def _variants_json(variants: Variants) -> dict[str, object]:
    return {
        "index": variants.index,
        "others": [[message_json(m) for m in tail] for tail in variants.others],
    }


def message_json(message: Message) -> dict[str, object]:
    """Сообщение в виде API; так же хранятся сообщения скрытых вариантов."""
    own = {} if message.variants is None else {"variants": _variants_json(message.variants)}
    if isinstance(message, UserMessage):
        return {
            "role": "user",
            "text": message.text,
            "images": _images_json(message.images),
            **own,
        }
    return {
        "role": "assistant",
        "text": message.text,
        "reasoning": message.reasoning,
        "status": message.status,
        "error": message.error,
        "usage": None if message.usage is None else asdict(message.usage),
        "model": message.model,
        "web": message.web,
        **own,
    }


def _records(value: object) -> list[dict[str, object]]:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _images(value: object) -> tuple[ImagePart, ...]:
    return tuple(
        ImagePart(name=str(i.get("name", "")), data_url=str(i.get("data_url", "")))
        for i in _records(value)
    )


def _usage(value: object) -> Usage | None:
    if not isinstance(value, dict):
        return None
    return Usage(
        prompt_tokens=_int(value, "prompt_tokens"),
        completion_tokens=_int(value, "completion_tokens"),
    )


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _variants(value: object) -> Variants | None:
    if not isinstance(value, dict):
        return None
    others = value.get("others")
    if not isinstance(others, list):
        return None
    return Variants(
        index=_int(value, "index"),
        others=tuple(tuple(_from_json(m) for m in _records(tail)) for tail in others),
    )


def _from_json(data: dict[str, object]) -> Message:
    """Обратное к `message_json`."""
    text = _text(data.get("text")) or ""
    variants = _variants(data.get("variants"))
    if data.get("role") == "user":
        return UserMessage(text=text, images=_images(data.get("images")), variants=variants)
    web = data.get("web")
    return AssistantMessage(
        text=text,
        reasoning=_text(data.get("reasoning")) or "",
        status=_answer_status(_text(data.get("status"))),
        error=_text(data.get("error")),
        usage=_usage(data.get("usage")),
        model=_text(data.get("model")),
        web=web if isinstance(web, dict) else None,
        variants=variants,
    )


def _message(row: ConversationMessageRow) -> Message:
    variants = _variants(row.variants)
    if row.role == "user":
        return UserMessage(text=row.text, images=_images(row.images), variants=variants)
    return AssistantMessage(
        text=row.text,
        reasoning=row.reasoning or "",
        status=_answer_status(row.status),
        error=row.error,
        usage=_usage(row.usage),
        model=row.model,
        web=row.web,
        variants=variants,
    )


def _message_row(cid: uuid.UUID, position: int, message: Message) -> ConversationMessageRow:
    variants = None if message.variants is None else _variants_json(message.variants)
    if isinstance(message, UserMessage):
        return ConversationMessageRow(
            conversation_id=cid,
            position=position,
            role="user",
            text=message.text,
            images=_images_json(message.images),
            variants=variants,
        )
    return ConversationMessageRow(
        conversation_id=cid,
        position=position,
        role="assistant",
        text=message.text,
        reasoning=message.reasoning,
        status=message.status,
        error=message.error,
        usage=None if message.usage is None else asdict(message.usage),
        model=message.model,
        web=message.web,
        variants=variants,
    )


def _meta(row: ConversationRow, message_count: int) -> ConversationMeta:
    return ConversationMeta(
        id=row.id,
        title=row.title,
        settings=settings_from_json(row.settings),
        revision=row.revision,
        message_count=message_count,
        created_at=row.created_at,
        updated_at=row.updated_at,
        document_id=row.document_id,
        quote=row.quote,
        context=row.context,
        transcription_id=row.transcription_id,
        sources=None if row.sources is None else tuple(row.sources),
    )


async def _deleted(
    session: AsyncSession, sources: Sequence[dict[str, object]]
) -> frozenset[uuid.UUID]:
    """Источники ответа, которых в базе больше нет."""
    if not sources:
        return frozenset()
    ids = source_ids(sources)
    found = await session.scalars(
        union_all(
            *(
                select(row.id).where(row.id.in_(ids))
                for row in (TranscriptionRow, DocumentRow, ConversationRow, KnowledgePageRow)
            )
        )
    )
    return ids - frozenset(found)


def source_ids(sources: Sequence[dict[str, object]]) -> frozenset[uuid.UUID]:
    return frozenset(uuid.UUID(str(source["id"])) for source in sources)


# --- SQL -------------------------------------------------------------------------------


class SqlConversationStore:
    """`ConversationStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    @staticmethod
    async def _count(session: AsyncSession, cid: uuid.UUID) -> int:
        count = await session.scalar(
            select(func.count())
            .select_from(ConversationMessageRow)
            .where(ConversationMessageRow.conversation_id == cid)
        )
        return count or 0

    async def create(
        self,
        title: str,
        settings: ChatSettings,
        messages: Sequence[Message],
        document: DocumentLink | None = None,
        imported: ImportOrigin | None = None,
        transcription: TranscriptionLink | None = None,
        search: SearchLink | None = None,
    ) -> Conversation:
        cid = uuid.uuid4()
        context: str | None = None
        async with self._session() as session:
            if document is not None:
                # FOR SHARE: документ не удалят, пока вставляется вопрос к нему
                found = await session.scalar(
                    select(DocumentRow.id)
                    .where(DocumentRow.id == document.id)
                    .with_for_update(read=True)
                )
                if found is None:
                    raise document_not_found("document.id")
            if transcription is not None:
                # то же для записи: ключ блокируется, пока вопрос не вставлен
                found = await session.scalar(
                    select(TranscriptionRow.id)
                    .where(TranscriptionRow.id == transcription.id)
                    .with_for_update(read=True, key_share=True)
                )
                if found is None:
                    raise linked_transcription_not_found()
                context = transcription.context
            elif document is not None:
                context = document.context
            elif search is not None:
                context = search.context
            row = ConversationRow(
                id=cid,
                title=title,
                settings=settings_json(settings),
                revision=0,
                document_id=None if document is None else document.id,
                quote=None if document is None else document.quote,
                context=context,
                transcription_id=None if transcription is None else transcription.id,
                sources=None if search is None else list(search.sources),
            )
            if imported is not None:
                row.import_source = imported.source
                row.import_id = imported.id
                row.created_at = imported.created_at
                row.updated_at = imported.updated_at
            session.add(row)
            # диалог вставляется раньше сообщений (внешний ключ)
            try:
                await session.flush()
            except IntegrityError as exc:
                if IMPORT_UNIQUE in str(exc.orig):
                    raise conversation_exists() from exc
                raise
            session.add_all(_message_row(cid, i, m) for i, m in enumerate(messages))
            await session.flush()
            await session.refresh(row)
            return Conversation(
                meta=_meta(row, len(messages)),
                messages=tuple(messages),
                deleted=await _deleted(session, row.sources or []),
            )

    async def get(self, cid: uuid.UUID) -> Conversation | None:
        async with self._session() as session:
            row = await session.get(ConversationRow, cid)
            if row is None:
                return None
            rows = await session.scalars(
                select(ConversationMessageRow)
                .where(ConversationMessageRow.conversation_id == cid)
                .order_by(ConversationMessageRow.position)
            )
            messages = tuple(_message(m) for m in rows)
            return Conversation(
                meta=_meta(row, len(messages)),
                messages=messages,
                deleted=await _deleted(session, row.sources or []),
            )

    async def list(self, query: ListQuery) -> Page:
        limit = max(1, min(query.limit, MAX_LIMIT))
        message = ConversationMessageRow
        count = (
            select(func.count())
            .select_from(message)
            .where(message.conversation_id == ConversationRow.id)
            .scalar_subquery()
        )
        statement = select(ConversationRow, count).where(
            ConversationRow.document_id.is_(None)
            if query.document is None
            else ConversationRow.document_id == query.document,
            ConversationRow.transcription_id.is_(None)
            if query.transcription is None
            else ConversationRow.transcription_id == query.transcription,
            ConversationRow.sources.is_not(None)
            if query.search
            else ConversationRow.sources.is_(None),
        )
        snippet: ColumnElement[str | None] = literal(None)
        if query.q:
            tsquery = func.websearch_to_tsquery(cast_("russian", REGCONFIG), query.q)
            matched = message.search.op("@@")(tsquery)
            own = message.conversation_id == ConversationRow.id
            snippet = (
                select(
                    func.ts_headline(
                        cast_("russian", REGCONFIG), message.text, tsquery, literal(SNIPPET_OPTIONS)
                    )
                )
                .where(own, matched)
                .order_by(message.position)
                .limit(1)
                .scalar_subquery()
            )
            statement = statement.where(
                or_(
                    ConversationRow.search.op("@@")(tsquery),
                    exists().where(own, matched),
                )
            )
        statement = statement.add_columns(snippet).order_by(
            ConversationRow.updated_at.desc(), ConversationRow.id.desc()
        )
        if query.before is not None:
            at, cid = query.before
            statement = statement.where(
                tuple_(ConversationRow.updated_at, ConversationRow.id)
                < tuple_(literal(at), literal(cid))
            )
        async with self._session() as session:
            rows = (await session.execute(statement.limit(limit + 1))).all()
        items = [
            ListItem(meta=_meta(row, total or 0), snippet=found if isinstance(found, str) else None)
            for row, total, found in rows[:limit]
        ]
        last = items[-1].meta if items and len(rows) > limit else None
        return Page(items=items, next=None if last is None else (last.updated_at, last.id))

    async def update_meta(
        self,
        cid: uuid.UUID,
        *,
        title: str | None = None,
        settings: ChatSettings | None = None,
    ) -> ConversationMeta | None:
        async with self._session() as session:
            row = await session.get(ConversationRow, cid, with_for_update=True)
            if row is None:
                return None
            if title is not None:
                row.title = title
            if settings is not None:
                row.settings = settings_json(settings)
            await session.flush()
            await session.refresh(row)
            return _meta(row, await self._count(session, cid))

    async def replace_tail(
        self, cid: uuid.UUID, *, revision: int, start: int, messages: Sequence[Message]
    ) -> ConversationMeta:
        async with self._session() as session:
            # FOR UPDATE сериализует записи одного диалога: вторая увидит новый revision
            row = await session.get(ConversationRow, cid, with_for_update=True)
            if row is None:
                raise conversation_not_found()
            if row.revision != revision:
                raise conversation_conflict()
            count = await self._count(session, cid)
            if start > count:
                raise from_out_of_range(count)
            await session.execute(
                delete(ConversationMessageRow).where(
                    ConversationMessageRow.conversation_id == cid,
                    ConversationMessageRow.position >= start,
                )
            )
            session.add_all(_message_row(cid, start + i, m) for i, m in enumerate(messages))
            row.revision = revision + 1
            row.updated_at = func.now()
            await session.flush()
            await session.refresh(row)
            return _meta(row, start + len(messages))

    async def delete(self, cid: uuid.UUID) -> bool:
        async with self._session() as session:
            deleted = await session.execute(
                delete(ConversationRow)
                .where(ConversationRow.id == cid)
                .returning(ConversationRow.id)
            )
            return deleted.scalar_one_or_none() is not None
