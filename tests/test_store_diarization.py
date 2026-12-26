"""Разметка спикеров в хранилище: одинаковое поведение фейка и PostgreSQL (`-m postgres`)."""

import uuid
from dataclasses import replace

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from ai_gateway.backends.base import DiarizationOptions
from ai_gateway.db.engine import make_sessions
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.store import (
    NewTranscription,
    SqlTranscriptionStore,
    TranscriptionParams,
    TranscriptionStore,
)
from tests.fakes import InMemoryTranscriptionStore, make_result

PARAMS = TranscriptionParams(
    model="whisper-base", language=None, prompt=None, temperature=0.0, word_timestamps=True
)
SPEAKERS = Speakers(
    "speakers", [LabeledTurn(0.0, 1.0, "S1"), LabeledTurn(1.0, 2.0, "S2")], {"S1": "Иван"}
)


def new(diarization: DiarizationOptions | None = None) -> NewTranscription:
    tid = uuid.uuid4()
    return NewTranscription(
        id=tid,
        status="queued",
        source="ui",
        title="a.wav",
        filename="a.wav",
        params=PARAMS,
        upload_path=f"uploads/{tid}.wav",
        diarization=diarization,
    )


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> TranscriptionStore:
    if request.param == "memory":
        return InMemoryTranscriptionStore()
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    return SqlTranscriptionStore(make_sessions(engine))


async def transcribed(
    store: TranscriptionStore, options: DiarizationOptions | None = None
) -> uuid.UUID:
    record = await store.create(new(options))
    claimed = await store.claim_next()
    assert claimed is not None and claimed.id == record.id
    await store.finish(record.id, make_result(), "audio/x.webm", 4)
    return record.id


async def test_create_with_diarization_queues_it(store):
    record = await store.create(new(DiarizationOptions(num_speakers=3)))
    assert record.diarization is not None
    assert (record.diarization.status, record.diarization.num_speakers) == ("queued", 3)
    # разметка ждёт своего распознавания
    claim = await store.claim_work()
    assert claim is not None and claim.kind == "transcription"
    assert await store.claim_work() is None


async def test_full_cycle(store):
    tid = await transcribed(store, DiarizationOptions())
    claim = await store.claim_work()
    assert claim is not None and claim.kind == "diarization" and claim.record.id == tid
    assert claim.record.diarization is not None and claim.record.diarization.status == "running"
    await store.finish_diarization(tid, SPEAKERS)
    record = await store.get(tid)
    assert record is not None and record.diarization is not None
    assert (record.diarization.status, record.diarization.speakers) == ("done", 2)
    assert await store.get_speakers(tid) == SPEAKERS
    # результат распознавания не тронут
    result = await store.get_result(tid)
    assert result is not None and result.text == "привет мир"


async def test_request_rules(store):
    tid = await transcribed(store)
    record = await store.get(tid)
    assert record is not None and record.diarization is None
    queued = await store.request_diarization(tid, DiarizationOptions(num_speakers=2))
    assert queued is not None and queued.diarization is not None
    assert queued.diarization.num_speakers == 2
    assert await store.request_diarization(tid, DiarizationOptions()) is None
    other = await store.create(new())
    assert await store.request_diarization(other.id, DiarizationOptions()) is None


async def test_order_between_queues(store):
    first = await transcribed(store)
    second = await store.create(new())
    await store.request_diarization(first, DiarizationOptions())
    # распознавание создано раньше запроса разметки — оно первое
    claim = await store.claim_work()
    assert claim is not None and (claim.kind, claim.record.id) == ("transcription", second.id)
    claim = await store.claim_work()
    assert claim is not None and (claim.kind, claim.record.id) == ("diarization", first)


async def test_fail_and_retry(store):
    tid = await transcribed(store, DiarizationOptions())
    await store.claim_work()
    await store.fail_diarization(tid, "плохо")
    record = await store.get(tid)
    assert record is not None and record.diarization is not None
    assert (record.diarization.status, record.diarization.error) == ("failed", "плохо")
    retried = await store.request_diarization(tid, DiarizationOptions())
    assert retried is not None and retried.diarization is not None
    assert (retried.diarization.status, retried.diarization.error) == ("queued", None)


async def test_cancel_without_and_with_previous(store):
    tid = await transcribed(store, DiarizationOptions())
    await store.cancel_diarization(tid)
    record = await store.get(tid)
    assert record is not None and record.diarization is None

    await store.request_diarization(tid, DiarizationOptions())
    await store.claim_work()
    await store.finish_diarization(tid, SPEAKERS)
    await store.request_diarization(tid, DiarizationOptions())
    await store.claim_work()
    await store.cancel_diarization(tid)
    record = await store.get(tid)
    assert record is not None and record.diarization is not None
    assert record.diarization.status == "done"
    assert await store.get_speakers(tid) == SPEAKERS


async def test_late_finish_after_cancel_is_ignored(store):
    tid = await transcribed(store, DiarizationOptions())
    await store.claim_work()
    await store.cancel_diarization(tid)
    await store.finish_diarization(tid, SPEAKERS)
    assert await store.get_speakers(tid) is None


async def test_save_and_clear_speakers(store):
    tid = await transcribed(store, DiarizationOptions())
    assert await store.save_speakers(tid, SPEAKERS) is False
    await store.claim_work()
    assert await store.clear_speakers(tid) is False  # идёт разметка
    await store.finish_diarization(tid, SPEAKERS)
    renamed = replace(SPEAKERS, names={"S2": "Мария"})
    assert await store.save_speakers(tid, renamed) is True
    assert await store.get_speakers(tid) == renamed
    assert await store.clear_speakers(tid) is True
    record = await store.get(tid)
    assert record is not None and record.diarization is None
    assert await store.get_speakers(tid) is None
    assert await store.save_speakers(tid, SPEAKERS) is False
    # снятая разметка — не «прежняя»: отмена новой не должна вернуть статус done
    await store.request_diarization(tid, DiarizationOptions())
    await store.cancel_diarization(tid)
    record = await store.get(tid)
    assert record is not None and record.diarization is None


async def test_requeue_running_diarization(store):
    tid = await transcribed(store, DiarizationOptions())
    await store.claim_work()
    assert await store.requeue_running() == 1
    record = await store.get(tid)
    assert record is not None and record.diarization is not None
    assert record.diarization.status == "queued"


async def test_delete_removes_speakers(store):
    tid = await transcribed(store, DiarizationOptions())
    await store.claim_work()
    await store.finish_diarization(tid, SPEAKERS)
    assert await store.delete(tid) is not None
    assert await store.get_speakers(tid) is None
