"""Задачи и решения из встреч (этап 17).

Пункт принадлежит либо записи, либо проекту. Проект пункта записи — проект самой записи: перенос
записи переносит и её задачи. Принятое переживает удаление записи — `leave_to_project`.
"""

import uuid
from collections.abc import Collection, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass
from datetime import date, datetime
from typing import Literal, NamedTuple, Protocol, TypedDict

from sqlalchemy import case, delete, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.db.models import (
    ActionItemRow,
    ActionScanRow,
    ProjectItemRow,
    ProjectRow,
    TranscriptionRow,
)
from ai_gateway.db.session import session_scope

ActionKind = Literal["task", "decision"]
# предложено моделью → принято → (задача) выполнено; отклонённое хранится, чтобы не предлагать снова
ActionStatus = Literal["proposed", "open", "done", "rejected"]
CONFIRMED: tuple[ActionStatus, ...] = ("open", "done")

MAX_TEXT = 500
MAX_NOTE = 100


class Scope(NamedTuple):
    """Чей список: проекта или одной записи."""

    kind: Literal["project", "transcription"]
    id: uuid.UUID


@dataclass(frozen=True, slots=True)
class NewAction:
    """Добавлено пользователем."""

    kind: ActionKind
    text: str
    owner: str = ""
    # срок словами, как сказали
    due: str = ""
    due_date: date | None = None


@dataclass(frozen=True, slots=True)
class FoundAction:
    """Найдено моделью; `start` — секунда записи."""

    kind: ActionKind
    text: str
    owner: str
    due: str
    start: float | None


class ActionChanges(TypedDict, total=False):
    kind: ActionKind
    status: ActionStatus
    text: str
    owner: str
    due: str
    due_date: date | None


@dataclass(frozen=True, slots=True)
class ActionItem:
    id: uuid.UUID
    kind: ActionKind
    status: ActionStatus
    text: str
    owner: str
    due: str
    due_date: date | None
    start: float | None
    # текст модели до правок; пусто — добавлено вручную
    original: str
    # название удалённой записи
    source: str
    transcription: uuid.UUID | None


@dataclass(frozen=True, slots=True)
class ScannedRecord:
    """Распознанная запись; `scanned_at` — когда в ней искали задачи."""

    id: uuid.UUID
    title: str
    scanned_at: datetime | None


@dataclass(frozen=True, slots=True)
class ActionBoard:
    items: list[ActionItem]
    records: list[ScannedRecord]


def settled(kind: ActionKind, status: ActionStatus) -> ActionStatus:
    """Решение не бывает выполненным."""
    return "open" if kind == "decision" and status == "done" else status


class ActionStore(Protocol):
    """Задачи и решения; ошибки соединения с БД — 503 `database_unavailable`."""

    async def board(self, scope: Scope) -> ActionBoard | None:
        """Пункты в порядке появления и готовые записи; `None` — нет проекта или записи."""
        ...

    async def create(self, scope: Scope, action: NewAction) -> ActionItem | None:
        """Сразу принято; `None` — нет проекта или записи."""
        ...

    async def update(self, aid: uuid.UUID, changes: ActionChanges) -> ActionItem | None: ...

    async def set_status(self, ids: Collection[uuid.UUID], status: ActionStatus) -> int:
        """Сколько из `ids` существует."""
        ...

    async def delete(self, aid: uuid.UUID) -> bool: ...

    async def save_scan(self, tid: uuid.UUID, found: Sequence[FoundAction]) -> int | None:
        """Добавляет предложения, кроме уже известных записи слово в слово; сколько добавлено,
        `None` — нет такой записи."""
        ...


def _item(row: ActionItemRow) -> ActionItem:
    return ActionItem(
        id=row.id,
        kind=row.kind,
        status=row.status,
        text=row.text,
        owner=row.owner,
        due=row.due,
        due_date=row.due_date,
        start=row.start_at,
        original=row.original,
        source=row.source,
        transcription=row.transcription_id,
    )


async def leave_to_project(session: AsyncSession, tid: uuid.UUID) -> None:
    """Перед удалением записи отдаёт принятое её проекту; остальное удалит каскад."""
    owner = await session.scalar(
        select(ProjectItemRow.project_id).where(ProjectItemRow.transcription_id == tid)
    )
    if owner is None:
        return
    title = select(TranscriptionRow.title).where(TranscriptionRow.id == tid).scalar_subquery()
    await session.execute(
        update(ActionItemRow)
        .where(ActionItemRow.transcription_id == tid, ActionItemRow.status.in_(CONFIRMED))
        .values(project_id=owner, transcription_id=None, start_at=None, source=title)
    )


async def rename_owners(session: AsyncSession, tid: uuid.UUID, names: Mapping[str, str]) -> None:
    """Спикеров записи переименовали: ответственные в её пунктах — тоже. Все имена меняются разом:
    спикеров могли поменять местами."""
    if not names:
        return
    owner = ActionItemRow.owner
    await session.execute(
        update(ActionItemRow)
        .where(ActionItemRow.transcription_id == tid, owner.in_(names))
        .values(owner=case(dict(names), value=owner, else_=owner))
    )


class SqlActionStore:
    """`ActionStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def _exists(self, session: AsyncSession, scope: Scope) -> bool:
        # строка держится до конца транзакции: владельца не удалят посреди записи
        table = ProjectRow if scope.kind == "project" else TranscriptionRow
        found = (
            select(table.id).where(table.id == scope.id).with_for_update(read=True, key_share=True)
        )
        return await session.scalar(found) is not None

    async def board(self, scope: Scope) -> ActionBoard | None:
        item, record, scan = ActionItemRow, TranscriptionRow, ActionScanRow
        items = select(item).order_by(item.number)
        records = (
            select(record.id, record.title, scan.scanned_at)
            .outerjoin(scan, scan.transcription_id == record.id)
            .where(record.status == "done")
            .order_by(record.created_at, record.id)
        )
        if scope.kind == "project":
            inside = select(ProjectItemRow.transcription_id).where(
                ProjectItemRow.project_id == scope.id,
                ProjectItemRow.transcription_id.is_not(None),
            )
            items = items.where(or_(item.project_id == scope.id, item.transcription_id.in_(inside)))
            records = records.where(record.id.in_(inside))
        else:
            items = items.where(item.transcription_id == scope.id)
            records = records.where(record.id == scope.id)
        async with self._session() as session:
            if not await self._exists(session, scope):
                return None
            return ActionBoard(
                [_item(row) for row in await session.scalars(items)],
                [ScannedRecord(*row) for row in await session.execute(records)],
            )

    async def create(self, scope: Scope, action: NewAction) -> ActionItem | None:
        async with self._session() as session:
            if not await self._exists(session, scope):
                return None
            row = ActionItemRow(
                id=uuid.uuid4(),
                project_id=scope.id if scope.kind == "project" else None,
                transcription_id=scope.id if scope.kind == "transcription" else None,
                status="open",
                **asdict(action),
            )
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return _item(row)

    async def update(self, aid: uuid.UUID, changes: ActionChanges) -> ActionItem | None:
        async with self._session() as session:
            row = await session.get(ActionItemRow, aid, with_for_update=True)
            if row is None:
                return None
            for name, value in changes.items():
                setattr(row, name, value)
            row.status = settled(row.kind, row.status)
            await session.flush()
            return _item(row)

    async def set_status(self, ids: Collection[uuid.UUID], status: ActionStatus) -> int:
        statement = (
            update(ActionItemRow)
            .where(ActionItemRow.id.in_(ids))
            .values(status=status)
            .returning(ActionItemRow.id)
        )
        async with self._session() as session:
            return len(list(await session.scalars(statement)))

    async def delete(self, aid: uuid.UUID) -> bool:
        async with self._session() as session:
            gone = delete(ActionItemRow).where(ActionItemRow.id == aid).returning(ActionItemRow.id)
            return await session.scalar(gone) is not None

    async def save_scan(self, tid: uuid.UUID, found: Sequence[FoundAction]) -> int | None:
        async with self._session() as session:
            # полная блокировка: два поиска по одной записи не добавят одно и то же дважды
            own = select(TranscriptionRow.id).where(TranscriptionRow.id == tid)
            if await session.scalar(own.with_for_update()) is None:
                return None
            said = select(ActionItemRow.original).where(ActionItemRow.transcription_id == tid)
            known = set(await session.scalars(said))
            rows = [
                {
                    "id": uuid.uuid4(),
                    "transcription_id": tid,
                    "kind": action.kind,
                    "status": "proposed",
                    "text": action.text,
                    "owner": action.owner,
                    "due": action.due,
                    "start_at": action.start,
                    "original": action.text,
                }
                for action in {a.text: a for a in found if a.text not in known}.values()
            ]
            if rows:
                await session.execute(insert(ActionItemRow).values(rows))
            await session.execute(
                insert(ActionScanRow)
                .values(transcription_id=tid)
                .on_conflict_do_update(
                    index_elements=[ActionScanRow.transcription_id],
                    set_={"scanned_at": func.now()},
                )
            )
            return len(rows)
