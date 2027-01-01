"""Открыт ли поиск в интернете агентам: один выключатель на весь шлюз (этап 19)."""

from contextlib import AbstractAsyncContextManager
from typing import Protocol

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.db.models import WebAccessRow
from ai_gateway.db.session import session_scope


class WebAccessStore(Protocol):
    """Ошибки соединения с БД — 503 `database_unavailable`."""

    async def get(self) -> bool: ...
    async def set(self, allowed: bool) -> None: ...


class SqlWebAccessStore:
    """`WebAccessStore` на PostgreSQL; нет строки — поиск агентам закрыт."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def get(self) -> bool:
        async with self._session() as session:
            return bool(await session.scalar(select(WebAccessRow.agents)))

    async def set(self, allowed: bool) -> None:
        statement = insert(WebAccessRow).values(id=1, agents=allowed)
        async with self._session() as session:
            await session.execute(
                statement.on_conflict_do_update(
                    index_elements=[WebAccessRow.id], set_={"agents": allowed}
                )
            )
