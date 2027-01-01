"""Проекты: записи, документы и диалоги одной темы (этап 16).

Принадлежность хранится отдельно от самих материалов: перенос не меняет
их `revision` и `updated_at`.
"""

import uuid
from collections import defaultdict
from collections.abc import Collection
from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Protocol, TypedDict

from sqlalchemy import Select, delete, literal, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import InstrumentedAttribute

from ai_gateway.db.models import (
    ConversationRow,
    DocumentRow,
    KnowledgePageRow,
    ProjectItemRow,
    ProjectRow,
    SearchSourceRow,
    TranscriptionRow,
)
from ai_gateway.db.session import session_scope
from ai_gateway.search.store import MaterialKind

ItemRef = tuple[MaterialKind, uuid.UUID]
MaterialSelect = Select[MaterialKind, uuid.UUID, str, datetime, bool, uuid.UUID | None]
KINDS: tuple[MaterialKind, ...] = ("transcription", "document", "conversation")

MAX_NAME = 200
# предел подсказки Whisper: термины проекта дополняют её (`MAX_HOTWORDS`)
MAX_HINT = 400
MAX_INSTRUCTIONS = 2000


@dataclass(frozen=True, slots=True)
class ProjectFields:
    """То, что задаёт пользователь."""

    name: str
    # имена и термины для распознавания
    hint: str = ""
    # указания модели: в начале системного промпта вопросов и диалогов проекта
    instructions: str = ""
    # модель новых вопросов; `None` — как без проекта
    model: str | None = None


class ProjectChanges(TypedDict, total=False):
    name: str
    hint: str
    instructions: str
    model: str | None


@dataclass(frozen=True, slots=True)
class Project:
    id: uuid.UUID
    fields: ProjectFields
    created_at: datetime
    items: list[ItemRef] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class ProjectMaterial:
    """Запись в любом состоянии, документ, диалог чата или ответ по архиву (`answer`)."""

    kind: MaterialKind
    id: uuid.UUID
    title: str
    created_at: datetime
    answer: bool
    project: uuid.UUID | None


def by_name(projects: Collection[Project]) -> list[Project]:
    return sorted(projects, key=lambda p: (p.fields.name.casefold(), p.created_at))


class ProjectStore(Protocol):
    """Проекты и их материалы; ошибки соединения с БД — 503 `database_unavailable`."""

    async def all_projects(self) -> list[Project]:
        """Все проекты по названию."""
        ...

    async def create(self, fields: ProjectFields) -> Project: ...

    async def update(self, pid: uuid.UUID, changes: ProjectChanges) -> Project | None: ...

    async def delete(self, pid: uuid.UUID) -> bool:
        """Материалы остаются — без проекта."""
        ...

    async def materials(self) -> list[ProjectMaterial]:
        """Всё, что может быть в проекте, новое первым."""
        ...

    async def move(self, items: Collection[ItemRef], project: uuid.UUID | None) -> int | None:
        """Переносит в проект (`None` — убирает из проекта).

        Возвращает, сколько из `items` существует; `None` — нет такого проекта.
        """
        ...

    async def sources(self, pid: uuid.UUID) -> set[int] | None:
        """Номера материалов и страниц проекта в индексе поиска; `None` — нет такого проекта."""
        ...


def _select(
    kind: MaterialKind,
    row: type[TranscriptionRow] | type[DocumentRow] | type[ConversationRow],
    link: InstrumentedAttribute[uuid.UUID | None],
) -> MaterialSelect:
    answer = ConversationRow.sources.is_not(None) if row is ConversationRow else literal(False)
    return select(
        literal(kind).label("kind"),
        row.id.label("id"),
        row.title.label("title"),
        row.created_at.label("created_at"),
        answer.label("answer"),
        ProjectItemRow.project_id.label("project"),
    ).outerjoin(ProjectItemRow, link == row.id)


def _kind_select(kind: MaterialKind) -> MaterialSelect:
    if kind == "transcription":
        return _select(kind, TranscriptionRow, ProjectItemRow.transcription_id)
    if kind == "document":
        return _select(kind, DocumentRow, ProjectItemRow.document_id)
    # вопросы к документу и записи идут за своим источником
    return _select(kind, ConversationRow, ProjectItemRow.conversation_id).where(
        ConversationRow.document_id.is_(None), ConversationRow.transcription_id.is_(None)
    )


_LINKS = {
    "transcription": ProjectItemRow.transcription_id,
    "document": ProjectItemRow.document_id,
    "conversation": ProjectItemRow.conversation_id,
}


def _item(row: ProjectItemRow) -> ItemRef:
    if row.transcription_id is not None:
        return "transcription", row.transcription_id
    if row.document_id is not None:
        return "document", row.document_id
    assert row.conversation_id is not None  # ck_project_items_one
    return "conversation", row.conversation_id


def _project(row: ProjectRow, items: list[ItemRef]) -> Project:
    fields = ProjectFields(row.name, row.hint, row.instructions, row.model)
    return Project(row.id, fields, row.created_at, items)


class SqlProjectStore:
    """`ProjectStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def all_projects(self) -> list[Project]:
        items: dict[uuid.UUID, list[ItemRef]] = defaultdict(list)
        async with self._session() as session:
            rows = list(await session.scalars(select(ProjectRow)))
            for item in await session.scalars(select(ProjectItemRow).order_by(ProjectItemRow.id)):
                items[item.project_id].append(_item(item))
            return by_name([_project(row, items[row.id]) for row in rows])

    async def create(self, fields: ProjectFields) -> Project:
        async with self._session() as session:
            row = ProjectRow(id=uuid.uuid4(), **asdict(fields))
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return _project(row, [])

    async def update(self, pid: uuid.UUID, changes: ProjectChanges) -> Project | None:
        async with self._session() as session:
            row = await session.get(ProjectRow, pid, with_for_update=True)
            if row is None:
                return None
            for name, value in changes.items():
                setattr(row, name, value)
            await session.flush()
            own = select(ProjectItemRow).where(ProjectItemRow.project_id == pid)
            items = await session.scalars(own.order_by(ProjectItemRow.id))
            return _project(row, [_item(item) for item in items])

    async def delete(self, pid: uuid.UUID) -> bool:
        async with self._session() as session:
            gone = delete(ProjectRow).where(ProjectRow.id == pid).returning(ProjectRow.id)
            return await session.scalar(gone) is not None

    async def materials(self) -> list[ProjectMaterial]:
        every = union_all(*(_kind_select(kind) for kind in KINDS)).subquery("every")
        statement = select(every).order_by(every.c.created_at.desc(), every.c.id.desc())
        async with self._session() as session:
            return [ProjectMaterial(*row) for row in await session.execute(statement)]

    async def move(self, items: Collection[ItemRef], project: uuid.UUID | None) -> int | None:
        total = 0
        async with self._session() as session:
            # строка держится до конца транзакции: проект не удалят посреди переноса
            if project is not None and not await session.get(
                ProjectRow, project, with_for_update={"key_share": True}
            ):
                return None
            for kind in KINDS:
                ids = {sid for item_kind, sid in items if item_kind == kind}
                if not ids:
                    continue
                one = _kind_select(kind).subquery("one")
                known = list(await session.scalars(select(one.c.id).where(one.c.id.in_(ids))))
                total += len(known)
                link = _LINKS[kind]
                if known and project is not None:
                    rows = [{"project_id": project, link.key: sid} for sid in known]
                    await session.execute(
                        insert(ProjectItemRow)
                        .values(rows)
                        .on_conflict_do_update(index_elements=[link], set_={"project_id": project})
                    )
                elif known:
                    await session.execute(delete(ProjectItemRow).where(link.in_(known)))
        return total

    async def sources(self, pid: uuid.UUID) -> set[int] | None:
        source, item = SearchSourceRow, ProjectItemRow
        statement = (
            select(source.id)
            .join(
                item,
                or_(
                    item.transcription_id == source.transcription_id,
                    item.document_id == source.document_id,
                    item.conversation_id == source.conversation_id,
                ),
            )
            .where(item.project_id == pid)
        )
        page = KnowledgePageRow
        pages = (
            select(source.id)
            .join(page, page.id == source.knowledge_id)
            .where(page.project_id == pid)
        )
        async with self._session() as session:
            if await session.get(ProjectRow, pid) is None:
                return None
            return {*await session.scalars(statement), *await session.scalars(pages)}
