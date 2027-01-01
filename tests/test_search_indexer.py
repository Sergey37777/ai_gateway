"""Фоновая индексация: порядок, ожидание, сбои модели (этап 11)."""

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest

from ai_gateway.backends.ollama_embed import OllamaEmbedder
from ai_gateway.conversations import ChatSettings, UserMessage
from ai_gateway.errors import GatewayError
from ai_gateway.registry import EmbeddingSpec
from ai_gateway.search.indexer import QUIET, RETRY_MODEL, RETRY_SOURCE, Indexer
from tests.fakes import (
    FakeClock,
    FakeOllama,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryKnowledgeStore,
    InMemoryProjectStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    make_result,
    new_transcription,
)

START = datetime(2030, 1, 1, tzinfo=UTC)
SPEC = EmbeddingSpec(
    name="search",
    backend="ollama-embedding",
    model="e",
    document_prefix="title: {title} | text: ",
)


@dataclass
class Rig:
    spec: EmbeddingSpec | None = SPEC
    clock: FakeClock = field(default_factory=FakeClock)
    ollama: FakeOllama = field(default_factory=FakeOllama)

    def __post_init__(self) -> None:
        self.records, self.documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
        self.conversations = InMemoryConversationStore(self.documents, self.records)
        self.search = InMemorySearchStore(self.records, self.documents, self.conversations)
        self.embedder = OllamaEmbedder(
            "http://ollama", read_timeout=5, transport=self.ollama.transport
        )
        self.indexer = Indexer(
            self.search,
            self.records,
            self.documents,
            self.conversations,
            self.embedder,
            self.spec,
            now=lambda: START + timedelta(seconds=self.clock()),
            interval=0.001,
            knowledge=InMemoryKnowledgeStore(InMemoryProjectStore(self.search)),
        )

    async def record(self, title: str = "Планёрка", status: Any = "done") -> uuid.UUID:
        new = new_transcription(title)
        await self.records.create(new)
        if status == "done":
            await self.records.finish(new.id, make_result("запуск в марте"), None, None)
        return new.id

    async def document(self, text: str = "запуск в марте", title: str = "План") -> uuid.UUID:
        return (await self.documents.create(title, "a.md", "markdown", text)).meta.id

    async def drain(self) -> int:
        steps = 0
        while await self.indexer.step():
            steps += 1
            assert steps < 50, "индексатор ходит по кругу"
        return steps

    def texts(self) -> dict[uuid.UUID, list[str]]:
        return {sid: [c.text for c in s.chunks] for sid, s in self.search.sources.items()}


@pytest.fixture
def rig() -> Rig:
    return Rig()


async def test_everything_is_indexed_with_vectors(rig):
    tid, did = await rig.record(), await rig.document()
    settings = ChatSettings("m", "", None, None, None)
    dialog = await rig.conversations.create("Чат", settings, [UserMessage("вопрос", ())])
    assert await rig.drain() == 3
    assert set(rig.search.sources) == {tid, did, dialog.meta.id}
    assert all(s.vectors is not None for s in rig.search.sources.values())
    assert ["title: План | text: запуск в марте"] in rig.ollama.embedded
    status = await rig.indexer.status()
    assert (status.total, status.indexed, status.failed) == (3, 3, [])


async def test_records_go_first(rig):
    did, tid = await rig.document(), await rig.record()
    await rig.indexer.step()
    assert set(rig.search.sources) == {tid}
    await rig.indexer.step()
    assert set(rig.search.sources) == {tid, did}


async def test_waits_while_recognition_is_running(rig):
    await rig.document()
    tid = await rig.record(status="running")
    assert await rig.indexer.step() is False
    assert rig.search.sources == {}
    await rig.records.finish(tid, make_result("текст"), None, None)
    assert await rig.drain() == 2


async def test_fresh_document_waits_for_silence(rig):
    did = await rig.document()
    meta = rig.documents.documents[did].meta
    rig.clock.advance((meta.updated_at - START).total_seconds() + 1)
    assert await rig.indexer.step() is False
    rig.clock.advance(QUIET.total_seconds())
    assert await rig.indexer.step() is True


async def test_no_model_indexes_text_only():
    rig = Rig(spec=None)
    did = await rig.document()
    assert await rig.drain() == 1
    assert rig.search.sources[did].vectors is None
    assert rig.ollama.embed_requests == []


async def test_ollama_down_saves_text_then_adds_vectors(rig):
    first, second = await rig.document(), await rig.document("бюджет")
    rig.ollama.embed_error = httpx.ConnectError("нет")
    await rig.drain()
    assert rig.texts() == {first: ["запуск в марте"], second: ["бюджет"]}
    # один отказ — и модель не дёргаем на каждый источник
    assert len(rig.ollama.embed_requests) == 1
    assert (await rig.indexer.status()).failed == []
    rig.ollama.embed_error = None
    assert await rig.indexer.step() is False
    rig.clock.advance(RETRY_MODEL.total_seconds())
    assert await rig.drain() == 2
    assert all(s.vectors is not None for s in rig.search.sources.values())


async def test_bad_source_does_not_stop_others(rig):
    bad = await rig.document("плохой")
    rig.ollama.embed_error = httpx.Response(400, json={"error": "too long"})
    assert await rig.indexer.step() is True
    rig.ollama.embed_error = None
    good = await rig.document("хороший")
    assert await rig.drain() == 1
    status = await rig.indexer.status()
    assert [(f.id, f.message) for f in status.failed] == [(bad, "too long")]
    # текст всё равно ищется по словам
    assert rig.texts()[bad] == ["плохой"]
    assert rig.search.sources[good].vectors is not None
    rig.clock.advance(RETRY_SOURCE.total_seconds() + 1)
    assert await rig.drain() == 1
    assert (await rig.indexer.status()).failed == []


async def test_edit_during_indexing_is_indexed_again(rig):
    """Правка посреди работы: старый текст не должен остаться под новым отпечатком."""
    did = await rig.document("старый")
    original = rig.search.replace

    async def edit_then_replace(*args: Any, **kwargs: Any) -> bool:
        rig.search.replace = original
        await rig.documents.write_text(did, revision=0, text="новый")
        stored: bool = await original(*args, **kwargs)
        return stored

    rig.search.replace = edit_then_replace
    await rig.drain()
    assert rig.texts() == {did: ["новый"]}


async def test_source_deleted_during_indexing(rig):
    did = await rig.document()
    original = rig.documents.get

    async def delete_then_get(asked: uuid.UUID) -> Any:
        await rig.documents.delete(did)
        return await original(asked)

    rig.documents.get = delete_then_get
    await rig.drain()
    assert rig.search.sources == {}


async def test_long_document_is_sent_in_batches(rig):
    await rig.document("\n\n".join(f"Абзац {i}. " + "слово " * 150 for i in range(80)))
    await rig.drain()
    assert len(rig.ollama.embed_requests) > 1
    assert max(len(r["input"]) for r in rig.ollama.embed_requests) <= 32
    source = next(iter(rig.search.sources.values()))
    assert source.vectors is not None
    assert len(source.vectors) == len(source.chunks) == 80


async def test_empty_document_is_done(rig):
    await rig.document("  \n")
    assert await rig.drain() == 1
    assert (await rig.indexer.status()).indexed == 1


async def test_run_survives_database_failure_and_stops(rig):
    rig.search.available = False
    task = asyncio.create_task(rig.indexer.run())
    await asyncio.sleep(0.01)
    did = await rig.document()
    rig.search.available = True
    async with asyncio.timeout(2):
        while did not in rig.search.sources:
            await asyncio.sleep(0.001)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


async def test_status_without_database(rig):
    rig.search.available = False
    with pytest.raises(GatewayError):
        await rig.indexer.status()


async def test_model_is_available_again_when_nothing_is_left(rig):
    """Недосчитанный источник удалили, пока модель молчала: статус не застревает на «нет»."""
    did = await rig.document()
    rig.ollama.embed_error = httpx.ConnectError("нет")
    await rig.drain()
    assert rig.indexer.available is False
    await rig.documents.delete(did)
    assert await rig.indexer.step() is False
    assert rig.indexer.available is False
    rig.clock.advance(RETRY_MODEL.total_seconds())
    assert await rig.indexer.step() is False
    assert rig.indexer.available is True
