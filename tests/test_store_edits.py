"""Правка расшифровки в хранилище: одинаковое поведение фейка и PostgreSQL (`-m postgres`)."""

import asyncio
import uuid
from dataclasses import replace

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from ai_gateway.backends.base import DiarizationOptions, TranscriptionResult, Word
from ai_gateway.db.engine import make_sessions
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.edits import SegmentRef, WordRange
from ai_gateway.errors import GatewayError
from ai_gateway.store import EditState, ListQuery, SqlTranscriptionStore, TranscriptionStore
from tests.fakes import InMemoryTranscriptionStore, make_result
from tests.test_store_diarization import new

WORDS = [Word(" привет", 0.0, 0.5), Word(" ляпин", 0.5, 1.0)]
RESULT = replace(make_result("привет ляпин"), words=WORDS)


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> TranscriptionStore:
    if request.param == "memory":
        return InMemoryTranscriptionStore()
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    return SqlTranscriptionStore(make_sessions(engine))


async def done(store: TranscriptionStore, result: TranscriptionResult = RESULT) -> uuid.UUID:
    record = await store.create(new())
    await store.claim_next()
    await store.finish(record.id, result, "audio/x.webm", 4)
    return record.id


async def test_edit_changes_text_words_and_search(store):
    tid = await done(store)
    assert await store.get_edit_state(tid) == EditState(0, False)
    assert await store.edit_result(tid, 0, WordRange(1, 2), "Гульнара") is True
    assert await store.get_edit_state(tid) == EditState(1, True)
    result = await store.get_result(tid)
    assert result is not None
    assert result.text == "привет Гульнара"
    assert result.segments[0].text == " привет Гульнара"
    assert result.words == [WORDS[0], Word(" Гульнара", 0.5, 1.0)]
    assert [i.record.id for i in (await store.list(ListQuery(q="Гульнара"))).items] == [tid]
    assert (await store.list(ListQuery(q="ляпин"))).items == []


async def test_edit_conflict_and_bad_target_change_nothing(store):
    tid = await done(store)
    await store.edit_result(tid, 0, WordRange(0, 1), "Привет")
    with pytest.raises(GatewayError) as error:
        await store.edit_result(tid, 0, WordRange(0, 1), "x")
    assert (error.value.status_code, error.value.code) == (409, "transcription_conflict")
    with pytest.raises(ValueError):
        await store.edit_result(tid, 1, WordRange(0, 9), "x")
    assert await store.get_edit_state(tid) == EditState(1, True)


async def test_reset_returns_recognized_after_two_edits(store):
    tid = await done(store)
    await store.edit_result(tid, 0, WordRange(1, 2), "Ляпин")
    await store.edit_result(tid, 1, WordRange(0, 2), "")
    assert await store.reset_result(tid, 2) is True
    assert await store.get_result(tid) == RESULT
    # счётчик растёт и при откате: старая вкладка не затрёт его
    assert await store.get_edit_state(tid) == EditState(3, False)
    with pytest.raises(GatewayError) as error:
        await store.reset_result(tid, 3)
    assert error.value.code == "invalid_state"
    with pytest.raises(GatewayError) as error:
        await store.reset_result(tid, 0)
    assert error.value.code == "transcription_conflict"


async def test_edit_without_words(store):
    tid = await done(store, make_result("привет ляпин"))
    await store.edit_result(tid, 0, SegmentRef(0), "Привет, Ляпин")
    result = await store.get_result(tid)
    assert result is not None
    assert (result.text, result.words) == ("Привет, Ляпин", None)
    await store.reset_result(tid, 1)
    assert await store.get_result(tid) == make_result("привет ляпин")


async def test_missing_record(store):
    assert await store.get_edit_state(uuid.uuid4()) is None
    assert await store.edit_result(uuid.uuid4(), 0, WordRange(0, 1), "x") is False
    assert await store.reset_result(uuid.uuid4(), 0) is False


async def test_edit_during_diarization_keeps_both(store):
    tid = await done(store)
    await store.request_diarization(tid, DiarizationOptions())
    await store.claim_diarization()
    await store.edit_result(tid, 0, WordRange(1, 2), "Ляпин")
    speakers = Speakers("speakers", [LabeledTurn(0.0, 1.0, "S1")])
    await store.finish_diarization(tid, speakers)
    result = await store.get_result(tid)
    assert result is not None and result.text == "привет Ляпин"
    assert await store.get_speakers(tid) == speakers


@pytest.mark.postgres
async def test_parallel_edits_one_wins(pg_engine):
    store = SqlTranscriptionStore(make_sessions(pg_engine))
    tid = await done(store)
    outcomes = await asyncio.gather(
        *(store.edit_result(tid, 0, WordRange(1, 2), f"вариант{i}") for i in range(4)),
        return_exceptions=True,
    )
    assert outcomes.count(True) == 1
    conflicts = [o for o in outcomes if isinstance(o, GatewayError)]
    assert [c.code for c in conflicts] == ["transcription_conflict"] * 3
    assert await store.get_edit_state(tid) == EditState(1, True)
