"""Какие материалы открыты агентам: отметка хранится отдельно от самих материалов (этап 15)."""

import uuid
from collections.abc import Collection
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from sqlalchemy import Select, delete, literal, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import InstrumentedAttribute

from ai_gateway.db.models import (
    AgentAccessRow,
    ConversationRow,
    DocumentRow,
    SearchSourceRow,
    TranscriptionRow,
)
from ai_gateway.db.session import session_scope
from ai_gateway.search.store import MaterialKind

MaterialSelect = Select[MaterialKind, uuid.UUID, str, datetime, bool]
KINDS: tuple[MaterialKind, ...] = ("transcription", "document", "conversation")


@dataclass(frozen=True, slots=True)
class Material:
    """Готовая запись, документ или обычный диалог."""

    kind: MaterialKind
    id: uuid.UUID
    title: str
    created_at: datetime
    allowed: bool


class AgentAccessStore(Protocol):
    """Отметки доступа; ошибки соединения с БД — 503 `database_unavailable`."""

    async def materials(self) -> list[Material]:
        """Все материалы, новые первыми."""
        ...

    async def find(self, kind: MaterialKind, sid: uuid.UUID) -> Material | None:
        """Открытый материал; закрытый и несуществующий — одинаково `None`."""
        ...

    async def set_allowed(
        self, items: Collection[tuple[MaterialKind, uuid.UUID]], allowed: bool
    ) -> int:
        """Открывает или закрывает; возвращает, сколько из `items` существует."""
        ...

    async def sources(self) -> set[int]:
        """Номера открытых источников в индексе поиска."""
        ...


def _select(
    kind: MaterialKind,
    row: type[TranscriptionRow] | type[DocumentRow] | type[ConversationRow],
    link: InstrumentedAttribute[uuid.UUID | None],
) -> MaterialSelect:
    return select(
        literal(kind).label("kind"),
        row.id.label("id"),
        row.title.label("title"),
        row.created_at.label("created_at"),
        AgentAccessRow.id.is_not(None).label("allowed"),
    ).outerjoin(AgentAccessRow, link == row.id)


def _kind_select(kind: MaterialKind) -> MaterialSelect:
    access = AgentAccessRow
    if kind == "transcription":
        return _select(kind, TranscriptionRow, access.transcription_id).where(
            TranscriptionRow.status == "done"
        )
    if kind == "document":
        return _select(kind, DocumentRow, access.document_id)
    # вопросы к документам, записям и архиву пересказывают источник, а он может быть закрыт
    return _select(kind, ConversationRow, access.conversation_id).where(
        ConversationRow.context.is_(None)
    )


_LINKS = {
    "transcription": AgentAccessRow.transcription_id,
    "document": AgentAccessRow.document_id,
    "conversation": AgentAccessRow.conversation_id,
}


class SqlAgentAccessStore:
    """`AgentAccessStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def materials(self) -> list[Material]:
        every = union_all(*(_kind_select(kind) for kind in KINDS)).subquery("every")
        statement = select(every).order_by(every.c.created_at.desc(), every.c.id.desc())
        async with self._session() as session:
            return [Material(*row) for row in await session.execute(statement)]

    async def find(self, kind: MaterialKind, sid: uuid.UUID) -> Material | None:
        one = _kind_select(kind).subquery("one")
        statement = select(one).where(one.c.id == sid, one.c.allowed)
        async with self._session() as session:
            row = (await session.execute(statement)).first()
            return None if row is None else Material(*row)

    async def set_allowed(
        self, items: Collection[tuple[MaterialKind, uuid.UUID]], allowed: bool
    ) -> int:
        total = 0
        async with self._session() as session:
            for kind in KINDS:
                ids = {sid for item_kind, sid in items if item_kind == kind}
                if not ids:
                    continue
                one = _kind_select(kind).subquery("one")
                known = list(await session.scalars(select(one.c.id).where(one.c.id.in_(ids))))
                total += len(known)
                link = _LINKS[kind]
                if known and allowed:
                    rows = [{link.key: sid} for sid in known]
                    await session.execute(
                        insert(AgentAccessRow).values(rows).on_conflict_do_nothing()
                    )
                elif known:
                    await session.execute(delete(AgentAccessRow).where(link.in_(known)))
        return total

    async def sources(self) -> set[int]:
        source, access = SearchSourceRow, AgentAccessRow
        statement = select(source.id).join(
            access,
            or_(
                access.transcription_id == source.transcription_id,
                access.document_id == source.document_id,
                access.conversation_id == source.conversation_id,
            ),
        )
        async with self._session() as session:
            return set(await session.scalars(statement))
