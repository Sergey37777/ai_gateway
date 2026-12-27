"""Установленные из каталога чат-модели (этап 12): протокол хранилища и PostgreSQL."""

from contextlib import AbstractAsyncContextManager
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Protocol

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ai_gateway.db.models import InstalledModelRow
from ai_gateway.db.session import session_scope

# замер меньше этой доли ожидаемого — часть модели осталась в обычной памяти
_FULL_SHARE = 0.8


@dataclass(frozen=True, slots=True)
class CheckResult:
    """Замер модели; `error` — не запустилась."""

    vram_mb: int | None
    tokens_per_second: float | None
    error: str | None
    checked_at: datetime


@dataclass(frozen=True, slots=True)
class InstalledModel:
    name: str
    source: str
    ollama_model: str
    context_length: int
    max_context_length: int | None
    size_bytes: int
    expected_bytes: int | None
    check: CheckResult | None = None

    @property
    def partly_in_ram(self) -> bool:
        """Часть слоёв не поместилась в видеопамять (по замеру)."""
        if self.check is None or self.check.vram_mb is None:
            return False
        expected = self.expected_bytes or self.size_bytes
        return self.check.vram_mb * 1024 * 1024 < expected * _FULL_SHARE


class ModelStore(Protocol):
    """Хранилище моделей; ошибки соединения с БД — 503 `database_unavailable`."""

    async def list(self) -> list[InstalledModel]: ...
    async def add(self, model: InstalledModel) -> None: ...
    async def set_context(self, name: str, context_length: int, expected_bytes: int | None) -> None:
        """Новое окно; прежний замер к нему не относится и сбрасывается."""
        ...

    async def set_check(self, name: str, check: CheckResult) -> None: ...
    async def delete(self, name: str) -> None: ...


class SqlModelStore:
    """`ModelStore` на PostgreSQL."""

    def __init__(self, sessions: async_sessionmaker[AsyncSession]) -> None:
        self._sessions = sessions

    def _session(self) -> AbstractAsyncContextManager[AsyncSession]:
        return session_scope(self._sessions)

    async def list(self) -> list[InstalledModel]:
        async with self._session() as session:
            rows = await session.scalars(
                select(InstalledModelRow).order_by(InstalledModelRow.created_at)
            )
            return [_model(row) for row in rows]

    async def add(self, model: InstalledModel) -> None:
        values = asdict(model)
        values.pop("check")
        async with self._session() as session:
            session.add(InstalledModelRow(**values))

    async def _update(self, name: str, values: dict[str, object]) -> None:
        async with self._session() as session:
            await session.execute(
                update(InstalledModelRow).where(InstalledModelRow.name == name).values(**values)
            )

    async def set_context(self, name: str, context_length: int, expected_bytes: int | None) -> None:
        await self._update(
            name,
            {
                "context_length": context_length,
                "expected_bytes": expected_bytes,
                "vram_mb": None,
                "tokens_per_second": None,
                "check_error": None,
                "checked_at": None,
            },
        )

    async def set_check(self, name: str, check: CheckResult) -> None:
        await self._update(
            name,
            {
                "vram_mb": check.vram_mb,
                "tokens_per_second": check.tokens_per_second,
                "check_error": check.error,
                "checked_at": check.checked_at,
            },
        )

    async def delete(self, name: str) -> None:
        async with self._session() as session:
            await session.execute(delete(InstalledModelRow).where(InstalledModelRow.name == name))


def _model(row: InstalledModelRow) -> InstalledModel:
    check = None
    if row.checked_at is not None:
        check = CheckResult(row.vram_mb, row.tokens_per_second, row.check_error, row.checked_at)
    return InstalledModel(
        name=row.name,
        source=row.source,
        ollama_model=row.ollama_model,
        context_length=row.context_length,
        max_context_length=row.max_context_length,
        size_bytes=row.size_bytes,
        expected_bytes=row.expected_bytes,
        check=check,
    )
