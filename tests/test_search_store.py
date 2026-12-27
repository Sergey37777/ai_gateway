"""Индекс поиска: общее поведение фейка и SQL-реализации (этап 11)."""

import uuid
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any

import numpy as np
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from ai_gateway.backends.base import DiarizationOptions
from ai_gateway.conversations import (
    ChatSettings,
    ConversationStore,
    DocumentLink,
    SqlConversationStore,
    TranscriptionLink,
    UserMessage,
)
from ai_gateway.db.engine import make_sessions
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.documents import DocumentStore, SqlDocumentStore
from ai_gateway.edits import SegmentRef
from ai_gateway.search.chunks import Chunk
from ai_gateway.search.store import SearchStore, SqlSearchStore, StaleSource
from ai_gateway.store import SqlTranscriptionStore
from tests.fakes import (
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    make_result,
    new_transcription,
)

# позже любых дат в хранилищах: «тишина» и повтор после ошибки по умолчанию прошли
LATER = datetime(2100, 1, 1, tzinfo=UTC)
AT = datetime(2099, 1, 1, tzinfo=UTC)
SETTINGS = ChatSettings("m", "", None, None, None)


@dataclass
class Stores:
    # Any: у фейков и SQL-хранилищ общий протокол, а тестам нужны и методы вне его
    records: Any
    documents: DocumentStore
    conversations: ConversationStore
    search: SearchStore

    async def record(self, title: str = "Планёрка") -> uuid.UUID:
        new = new_transcription(title)
        await self.records.create(new)
        await self.records.finish(new.id, make_result("запуск в марте"), None, None)
        return new.id

    async def stale(self, **extra: Any) -> list[StaleSource]:
        options: dict[str, Any] = {
            "model": "m1",
            "quiet_before": LATER,
            "retry_before": AT,
            "limit": 100,
        }
        return await self.search.stale(**(options | extra))

    async def index(self, source: StaleSource, model: str | None = "m1", **extra: Any) -> bool:
        vectors = None if model is None else [[3.0, 4.0]]
        return await self.search.replace(
            source, model=model, chunks=[Chunk("текст", "подпись")], vectors=vectors, at=AT, **extra
        )


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest) -> Stores:
    if request.param == "memory":
        records, documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
        conversations = InMemoryConversationStore(documents=documents, transcriptions=records)
        records.conversations = documents.conversations = conversations
        search = InMemorySearchStore(records, documents, conversations)
        return Stores(records, documents, conversations, search)
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    sessions = make_sessions(engine)
    return Stores(
        SqlTranscriptionStore(sessions),
        SqlDocumentStore(sessions),
        SqlConversationStore(sessions),
        SqlSearchStore(sessions),
    )


async def _document(stores: Stores, title: str = "План") -> uuid.UUID:
    return (await stores.documents.create(title, "a.md", "markdown", "текст")).meta.id


async def _dialog(stores: Stores, **link: Any) -> uuid.UUID:
    created = await stores.conversations.create("Диалог", SETTINGS, [UserMessage("а", ())], **link)
    return created.meta.id


async def test_new_sources_records_first_then_newest(stores):
    first = await _document(stores, "Старый")
    second = await _document(stores, "Новый")
    record = await stores.record()
    assert [(s.kind, s.id, s.title) for s in await stores.stale()] == [
        ("transcription", record, "Планёрка"),
        ("document", second, "Новый"),
        ("document", first, "Старый"),
    ]
    assert len(await stores.stale(limit=1)) == 1


async def test_indexed_source_is_not_stale(stores):
    await stores.record()
    await _document(stores)
    await _dialog(stores)
    for source in await stores.stale():
        assert not source.known
        assert await stores.index(source)
    assert await stores.stale() == []


async def test_unfinished_record_and_questions_are_skipped(stores):
    """Ответы по документу и записи пересказывают источник — искать нужно сам источник."""
    record, document = await stores.record(), await _document(stores)
    await stores.records.create(new_transcription("В очереди", "queued"))
    await _dialog(stores, document=DocumentLink(document, "ц", "к"))
    await _dialog(stores, transcription=TranscriptionLink(record, "к"))
    assert {s.id for s in await stores.stale()} == {record, document}


async def test_document_waits_for_silence_and_record_does_not(stores):
    record, _document_id, _dialog_id = (
        await stores.record(),
        await _document(stores),
        await _dialog(stores),
    )
    early = datetime(2000, 1, 1, tzinfo=UTC)
    assert [s.id for s in await stores.stale(quiet_before=early)] == [record]


async def _stale_after(stores: Stores, change: Any) -> list[uuid.UUID]:
    for source in await stores.stale():
        await stores.index(source)
    await change
    found = await stores.stale()
    assert all(s.known is False for s in found)
    return [s.id for s in found]


async def test_document_edit_and_rename(stores):
    did = await _document(stores)
    edit = stores.documents.write_text(did, revision=0, text="другой")
    assert await _stale_after(stores, edit) == [did]
    assert await _stale_after(stores, stores.documents.rename(did, "Иначе", "b.md")) == [did]


async def test_dialog_message_and_rename(stores):
    cid = await _dialog(stores)
    tail = stores.conversations.replace_tail(
        cid, revision=0, start=1, messages=[UserMessage("б", ())]
    )
    assert await _stale_after(stores, tail) == [cid]
    assert await _stale_after(stores, stores.conversations.update_meta(cid, title="Х")) == [cid]


async def test_record_edit_rename_and_speakers(stores):
    tid = await stores.record()
    assert await _stale_after(stores, stores.records.rename(tid, "Иначе")) == [tid]
    edit = stores.records.edit_result(tid, 0, SegmentRef(0), "запуск в мае")
    assert await _stale_after(stores, edit) == [tid]


async def test_speaker_names_change_the_fingerprint(stores):
    tid = await stores.record()
    await stores.records.request_diarization(tid, DiarizationOptions())
    await stores.records.claim_diarization()
    who = Speakers("m", [LabeledTurn(0, 5, "S1")], {})
    assert await _stale_after(stores, stores.records.finish_diarization(tid, who)) == [tid]
    named = stores.records.save_speakers(tid, replace(who, names={"S1": "Анна"}))
    assert await _stale_after(stores, named) == [tid]


async def test_other_model_makes_it_stale_but_keeps_text_known(stores):
    did = await _document(stores)
    await stores.index((await stores.stale())[0], model=None)
    assert await stores.stale(model=None) == []
    found = await stores.stale(model="m2")
    assert [(s.id, s.known) for s in found] == [(did, True)]


async def test_failed_source_is_retried_later(stores):
    did = await _document(stores)
    await stores.index((await stores.stale())[0], error="слишком длинный")
    assert await stores.stale(retry_before=AT) == []
    assert [s.id for s in await stores.stale(retry_before=AT + timedelta(seconds=1))] == [did]


async def test_replace_is_atomic_and_not_additive(stores):
    did = await _document(stores)
    source = (await stores.stale())[0]
    await stores.index(source)
    await stores.search.replace(
        source, model=None, chunks=[Chunk("а", "п"), Chunk("б", "п")], vectors=None, at=AT
    )
    await stores.index(source)
    status = await stores.search.status("m1")
    assert (status.total, status.indexed, status.chunks) == (1, 1, 1)
    await stores.documents.delete(did)
    status = await stores.search.status("m1")
    assert (status.total, status.indexed, status.chunks) == (0, 0, 0)


async def test_source_deleted_during_indexing(stores):
    did = await _document(stores)
    source = (await stores.stale())[0]
    await stores.documents.delete(did)
    assert await stores.index(source) is False


async def test_status(stores):
    await stores.record("Готовая")
    await _document(stores, "Сломанный")
    await _dialog(stores)
    for source in await stores.stale():
        if source.kind == "transcription":
            await stores.index(source)
        elif source.kind == "document":
            await stores.index(source, error="не вышло")
    status = await stores.search.status("m1")
    assert (status.total, status.indexed) == (3, 1)
    assert [(f.kind, f.title, f.message) for f in status.failed] == [
        ("document", "Сломанный", "не вышло")
    ]
    # модель сменили: прежние векторы не считаются готовыми, тексты — считаются
    assert (await stores.search.status("m2")).indexed == 0
    assert (await stores.search.status(None)).indexed == 1


@pytest.mark.postgres
async def test_sql_row(pg_engine):
    sessions = make_sessions(pg_engine)
    await SqlDocumentStore(sessions).create("План", "a.md", "markdown", "текст")
    search = SqlSearchStore(sessions)
    source = (await search.stale(model="m", quiet_before=LATER, retry_before=AT, limit=1))[0]
    chunk = Chunk("Запуск в марте", "План › Сроки", char_start=3, char_end=17)
    await search.replace(source, model="m", chunks=[chunk], vectors=[[3.0, 4.0]], at=AT)
    async with pg_engine.connect() as connection:
        row = (await connection.execute(text("SELECT * FROM search_chunks"))).one()
        found = await connection.scalar(
            text(
                "SELECT count(*) FROM search_chunks "
                "WHERE search @@ to_tsquery('russian', 'сроках & запуски')"
            )
        )
    assert (row.position, row.text, row.char_start, row.char_end) == (0, chunk.text, 3, 17)
    # вектор хранится нормированным: близость — скалярное произведение
    assert np.frombuffer(row.vector, "<f4").tolist() == pytest.approx([0.6, 0.8])
    assert found == 1


async def _index_text(stores: Stores, title: str, *texts: str) -> uuid.UUID:
    did = await _document(stores, title)
    source = next(s for s in await stores.stale() if s.id == did)
    chunks = [Chunk(t, title, char_start=i, char_end=i + 1) for i, t in enumerate(texts)]
    vectors = [[1.0, float(i)] for i in range(len(texts))]
    await stores.search.replace(source, model="m1", chunks=chunks, vectors=vectors, at=AT)
    return did


async def _found(stores: Stores, query: str, **extra: Any) -> list[str]:
    options: dict[str, Any] = {"kinds": None, "limit": 50}
    keys = await stores.search.words(query, **(options | extra))
    found = await stores.search.chunks(keys)
    return [found[key].chunk.text for key in keys]


async def test_words_any_of_them(stores):
    await _index_text(stores, "Док", "срок запуска", "запуск", "кошка")
    assert await _found(stores, "сроки запуска") == ["срок запуска", "запуск"]
    assert await _found(stores, "сроки запуска", limit=1) == ["срок запуска"]
    assert await _found(stores, "сроки", kinds=["conversation"]) == []
    assert await _found(stores, "сроки", kinds=["document"]) == ["срок запуска"]


async def test_words_in_title(stores):
    await _index_text(stores, "Смета", "просто текст")
    assert await _found(stores, "смета") == ["просто текст"]


@pytest.mark.parametrize("query", ["и что там", "???", "' & | ! :*", "\\", "😀"])
async def test_words_strange_queries(stores, query):
    await _index_text(stores, "Док", "срок запуска")
    assert await _found(stores, query) == []


async def test_vectors_only_of_this_model(stores):
    await _index_text(stores, "Док", "а", "б")
    [source] = await stores.search.vector_sources("m1")
    assert (source.kind, source.version) == ("document", AT)
    rows = await stores.search.vectors([source.source_id])
    assert [(r.source_id, r.position) for r in rows] == [
        (source.source_id, 0),
        (source.source_id, 1),
    ]
    second = np.frombuffer(rows[1].vector, "<f4").tolist()
    assert second == pytest.approx([0.5**0.5, 0.5**0.5])
    assert await stores.search.vector_sources("m2") == []
    assert await stores.search.vectors([]) == []


async def test_chunk_belongs_to_its_source(stores):
    did = await _index_text(stores, "Док", "а", "б")
    [source] = await stores.search.vector_sources("m1")
    key = (source.source_id, 1)
    found = await stores.search.chunks([key, (source.source_id, 7), (10**6, 0)])
    assert set(found) == {key}
    hit = found[key]
    assert (hit.kind, hit.id, hit.title, hit.chunk.text) == ("document", did, "Док", "б")
    assert (hit.chunk.char_start, hit.chunk.caption) == (1, "Док")
    document = await stores.documents.get(did)
    assert document is not None
    assert hit.created_at == document.meta.created_at
