"""Хранилище установленных моделей: общее поведение фейка и SQL-реализации (этап 12)."""

from datetime import UTC, datetime

import pytest

from ai_gateway.db.engine import make_sessions
from ai_gateway.installed import CheckResult, InstalledModel, ModelStore, SqlModelStore
from tests.fakes import InMemoryModelStore

GIB = 1024**3
MODEL = InstalledModel(
    name="qwen3-8b",
    source="hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M",
    ollama_model="aigw/qwen3-8b",
    context_length=32768,
    max_context_length=40960,
    size_bytes=5 * GIB,  # больше int32
    expected_bytes=9 * GIB,
)
CHECK = CheckResult(9500, 80.5, None, datetime(2026, 12, 26, tzinfo=UTC))


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> ModelStore:
    if request.param == "memory":
        return InMemoryModelStore()
    return SqlModelStore(make_sessions(request.getfixturevalue("pg_engine")))


async def test_add_check_context_delete(store):
    assert await store.list() == []
    await store.add(MODEL)
    assert await store.list() == [MODEL]
    await store.set_check("qwen3-8b", CHECK)
    [checked] = await store.list()
    assert checked.check == CHECK
    # новое окно — прежний замер к нему не относится
    await store.set_context("qwen3-8b", 8192, None)
    [changed] = await store.list()
    assert (changed.context_length, changed.expected_bytes, changed.check) == (8192, None, None)
    await store.delete("qwen3-8b")
    await store.delete("qwen3-8b")
    assert await store.list() == []
