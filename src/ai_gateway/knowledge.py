"""База знаний: решения, которые предлагает агент и подтверждает пользователь (этап 18)."""

import re
import uuid
from collections.abc import Collection, Mapping
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import Literal, Protocol

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.db.models import (
    KnowledgePageRow,
    KnowledgeProposalRow,
    KnowledgeVersionRow,
    ProjectRow,
)
from ai_gateway.db.session import session_scope
from ai_gateway.errors import (
    GatewayError,
    knowledge_conflict,
    knowledge_not_found,
    knowledge_queue_full,
    project_not_found,
)

Section = Literal[
    "problem", "symptoms", "cause", "solution", "verification", "failed_attempts", "applies_to"
]
# заполненные разделы в порядке `SECTIONS`; в правках пустая строка — очистить раздел
Sections = dict[Section, str]

# заголовок раздела и предел в знаках
SECTIONS: dict[Section, tuple[str, int]] = {
    "problem": ("Проблема", 2000),
    "symptoms": ("Симптомы", 3000),
    "cause": ("Причина", 2000),
    "solution": ("Решение", 8000),
    "verification": ("Как проверить", 2000),
    "failed_attempts": ("Что не помогло", 3000),
    "applies_to": ("Версии и условия", 1000),
}
REQUIRED: tuple[Section, ...] = ("problem", "solution")
MAX_TITLE = 200
# страница читается одним вызовом и помещается в окно небольшой модели
MAX_PAGE = 15_000
MAX_PENDING = 100

_UNSTORABLE = re.compile("[\x00\ud800-\udfff]")


def _invalid(message: str, param: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param=param)


def _clean(value: str, label: str, limit: int, param: str) -> str:
    value = value.strip()
    if len(value) > limit:
        raise _invalid(f"«{label}»: {len(value)} знаков, можно не больше {limit}", param)
    # PostgreSQL не хранит ни NUL, ни одиночные суррогаты
    if _UNSTORABLE.search(value):
        raise _invalid(f"«{label}»: недопустимый символ", param)
    return value


def clean_title(value: str) -> str:
    title = " ".join(_clean(value, "Название", MAX_TITLE, "title").split())
    if not title:
        raise _invalid("«Название» не заполнено", "title")
    return title


def clean_note(value: str, label: str, limit: int, param: str) -> str:
    """Автор или причина правки."""
    return _clean(value, label, limit, param)


def clean_changes(given: Mapping[Section, str]) -> Sections:
    """Переданные разделы в порядке страницы; пустой — очистить."""
    return {
        name: _clean(given[name], label, limit, name)
        for name, (label, limit) in SECTIONS.items()
        if name in given
    }


def apply_changes(base: Sections, changes: Sections) -> Sections:
    """Итог правки без проверок: показать можно и то, что принять нельзя."""
    both = base | changes
    return {name: both[name] for name in SECTIONS if both.get(name)}


def merge(title: str, base: Sections, changes: Sections) -> Sections:
    """Итог правки; нет обязательного раздела или страница велика — 400."""
    sections = apply_changes(base, changes)
    for name in REQUIRED:
        if name not in sections:
            raise _invalid(f"«{SECTIONS[name][0]}» не заполнено", name)
    size = len(render(title, sections))
    if size > MAX_PAGE:
        raise _invalid(f"Страница целиком: {size} знаков, можно не больше {MAX_PAGE}", "sections")
    return sections


def render(title: str, sections: Sections) -> str:
    """Markdown страницы: один и тот же для поиска, агента и экрана."""
    parts = [f"# {title}"]
    for name, text in sections.items():
        parts += [f"## {SECTIONS[name][0]}", text]
    return "\n\n".join(parts) + "\n"


# --- хранилище ------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Page:
    """Принятая страница."""

    id: uuid.UUID
    title: str
    sections: Sections
    revision: int
    project: uuid.UUID | None
    created_at: datetime
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class Version:
    revision: int
    title: str
    sections: Sections
    # пусто — правил пользователь
    author: str
    reason: str
    created_at: datetime


@dataclass(frozen=True, slots=True)
class NewProposal:
    """Новая страница (`page=None`) или только изменённое в прежней."""

    page: uuid.UUID | None
    base_revision: int | None
    # `None` — название прежнее
    title: str | None
    # пустой раздел — очистить
    sections: Sections
    author: str
    reason: str

    def same(self, other: "NewProposal") -> bool:
        """То же содержание: повтор запроса не создаёт второго предложения."""
        return (self.page, self.base_revision, self.title, self.sections) == (
            other.page,
            other.base_revision,
            other.title,
            other.sections,
        )


@dataclass(frozen=True, slots=True)
class Proposal:
    id: uuid.UUID
    content: NewProposal
    created_at: datetime


def by_title(pages: Collection[Page]) -> list[Page]:
    return sorted(pages, key=lambda p: (p.title.casefold(), p.created_at))


class KnowledgeStore(Protocol):
    """Страницы и предложения; ошибки соединения с БД — 503 `database_unavailable`."""

    async def pages(self) -> list[Page]:
        """Принятые страницы по названию."""
        ...

    async def page(self, pid: uuid.UUID) -> Page | None: ...

    async def versions(self, pid: uuid.UUID) -> list[Version]:
        """Все версии страницы, нынешняя — первой."""
        ...

    async def save(
        self, pid: uuid.UUID, revision: int, title: str, sections: Sections, reason: str = ""
    ) -> Page | None:
        """Правка пользователя; `revision` не совпал — 409, текст прежний — версии не будет."""
        ...

    async def set_project(self, pid: uuid.UUID, project: uuid.UUID | None) -> Page | None: ...

    async def delete(self, pid: uuid.UUID) -> bool:
        """Вместе с версиями и предложениями."""
        ...

    async def proposals(self) -> list[Proposal]:
        """Ждущие подтверждения, старые первыми."""
        ...

    async def proposal(self, pid: uuid.UUID) -> Proposal | None: ...

    async def propose(self, new: NewProposal) -> Proposal:
        """Ставит в очередь; такое же уже ждёт — возвращает его."""
        ...

    async def accept(
        self,
        pid: uuid.UUID,
        revision: int | None,
        title: str,
        sections: Sections,
        project: uuid.UUID | None,
    ) -> Page | None:
        """Записывает показанный пользователю текст; `None` — предложения уже нет.

        `revision` — страницы на экране, у новой `None`; не совпал — 409. `project` — только
        для новой страницы.
        """
        ...

    async def reject(self, pid: uuid.UUID) -> bool:
        """Удаляет предложение совсем: в нём мог оказаться секрет."""
        ...


def _ordered(raw: Mapping[str, str]) -> Sections:
    # JSONB порядок ключей не хранит
    return {name: raw[name] for name in SECTIONS if name in raw}


def _page(row: KnowledgePageRow) -> Page:
    return Page(
        row.id,
        row.title,
        _ordered(row.sections),
        row.revision,
        row.project_id,
        row.created_at,
        row.updated_at,
    )


def _proposal(row: KnowledgeProposalRow) -> Proposal:
    content = NewProposal(
        row.page_id, row.base_revision, row.title, _ordered(row.sections), row.author, row.reason
    )
    return Proposal(row.id, content, row.created_at)


# проверка «такое уже ждёт» и предела очереди — по одному запросу
_PROPOSE_LOCK = 18_001


class SqlKnowledgeStore:
    """`KnowledgeStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def pages(self) -> list[Page]:
        async with self._session() as session:
            rows = await session.scalars(select(KnowledgePageRow))
            return by_title([_page(row) for row in rows])

    async def page(self, pid: uuid.UUID) -> Page | None:
        async with self._session() as session:
            row = await session.get(KnowledgePageRow, pid)
            return None if row is None else _page(row)

    async def versions(self, pid: uuid.UUID) -> list[Version]:
        row = KnowledgeVersionRow
        statement = select(row).where(row.page_id == pid).order_by(row.revision.desc())
        async with self._session() as session:
            return [
                Version(v.revision, v.title, _ordered(v.sections), v.author, v.reason, v.created_at)
                for v in await session.scalars(statement)
            ]

    async def save(
        self, pid: uuid.UUID, revision: int, title: str, sections: Sections, reason: str = ""
    ) -> Page | None:
        async with self._session() as session:
            row = await session.get(KnowledgePageRow, pid, with_for_update=True)
            if row is None:
                return None
            if row.revision != revision:
                raise knowledge_conflict()
            return await self._write(session, row, title, sections, "", reason)

    async def _write(
        self,
        session: AsyncSession,
        row: KnowledgePageRow,
        title: str,
        sections: Sections,
        author: str,
        reason: str,
    ) -> Page:
        """Следующая версия заблокированной (или новой, с `revision` 0) страницы."""
        if row.revision and (row.title, _ordered(row.sections)) == (title, sections):
            return _page(row)
        row.title, row.sections = title, {str(name): text for name, text in sections.items()}
        row.revision += 1
        row.updated_at = func.now()
        session.add(row)
        await session.flush()
        session.add(
            KnowledgeVersionRow(
                page_id=row.id,
                revision=row.revision,
                title=title,
                sections=row.sections,
                author=author,
                reason=reason,
            )
        )
        await session.flush()
        await session.refresh(row)
        return _page(row)

    async def set_project(self, pid: uuid.UUID, project: uuid.UUID | None) -> Page | None:
        async with self._session() as session:
            row = await session.get(KnowledgePageRow, pid, with_for_update=True)
            if row is None:
                return None
            await self._check_project(session, project)
            row.project_id = project
            await session.flush()
            return _page(row)

    async def _check_project(self, session: AsyncSession, project: uuid.UUID | None) -> None:
        # строка держится до конца транзакции: проект не удалят между проверкой и записью
        if project is not None and not await session.get(
            ProjectRow, project, with_for_update={"key_share": True}
        ):
            raise project_not_found()

    async def delete(self, pid: uuid.UUID) -> bool:
        row = KnowledgePageRow
        async with self._session() as session:
            gone = delete(row).where(row.id == pid).returning(row.id)
            return await session.scalar(gone) is not None

    async def proposals(self) -> list[Proposal]:
        async with self._session() as session:
            return await self._proposals(session)

    async def _proposals(self, session: AsyncSession) -> list[Proposal]:
        row = KnowledgeProposalRow
        return [_proposal(r) for r in await session.scalars(select(row).order_by(row.number))]

    async def proposal(self, pid: uuid.UUID) -> Proposal | None:
        async with self._session() as session:
            row = await session.get(KnowledgeProposalRow, pid)
            return None if row is None else _proposal(row)

    async def propose(self, new: NewProposal) -> Proposal:
        async with self._session() as session:
            await session.execute(select(func.pg_advisory_xact_lock(_PROPOSE_LOCK)))
            if new.page is not None and not await session.get(
                KnowledgePageRow, new.page, with_for_update={"key_share": True}
            ):
                raise knowledge_not_found()
            waiting = await self._proposals(session)
            for proposal in waiting:
                if proposal.content.same(new):
                    return proposal
            if len(waiting) >= MAX_PENDING:
                raise knowledge_queue_full(MAX_PENDING)
            row = KnowledgeProposalRow(
                id=uuid.uuid4(),
                page_id=new.page,
                base_revision=new.base_revision,
                title=new.title,
                sections={str(name): text for name, text in new.sections.items()},
                author=new.author,
                reason=new.reason,
            )
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return _proposal(row)

    async def accept(
        self,
        pid: uuid.UUID,
        revision: int | None,
        title: str,
        sections: Sections,
        project: uuid.UUID | None,
    ) -> Page | None:
        async with self._session() as session:
            # сначала страница, потом предложение — в том же порядке их блокирует удаление страницы
            waiting = KnowledgeProposalRow
            target = await session.scalar(select(waiting.page_id).where(waiting.id == pid))
            row = (
                None
                if target is None
                else await session.get(KnowledgePageRow, target, with_for_update=True)
            )
            # второе нажатие ждёт здесь и предложения уже не находит
            proposal = await session.get(KnowledgeProposalRow, pid, with_for_update=True)
            if proposal is None:
                return None
            if proposal.page_id is None:
                if revision is not None:
                    raise knowledge_conflict()
                await self._check_project(session, project)
                row = KnowledgePageRow(id=uuid.uuid4(), revision=0, project_id=project)
            else:
                if row is None:
                    return None
                if row.revision != revision:
                    raise knowledge_conflict()
            author, reason = proposal.author, proposal.reason
            await session.delete(proposal)
            return await self._write(session, row, title, sections, author, reason)

    async def reject(self, pid: uuid.UUID) -> bool:
        row = KnowledgeProposalRow
        async with self._session() as session:
            gone = delete(row).where(row.id == pid).returning(row.id)
            return await session.scalar(gone) is not None
