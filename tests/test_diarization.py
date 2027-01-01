"""Разметка спикеров (этап 7): метки, реестр, очередь и сервис, API — без моделей и БД."""

import asyncio
import copy
import io
import threading
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from starlette.datastructures import UploadFile

from ai_gateway.app import create_app
from ai_gateway.backends import sherpa
from ai_gateway.backends.base import DiarizationOptions, SpeakerTurn
from ai_gateway.config import Settings
from ai_gateway.diarization import (
    LabeledTurn,
    Speakers,
    apply_names,
    label_turns,
    speakers_from_json,
    speakers_json,
)
from ai_gateway.errors import GatewayError
from ai_gateway.files import DataDir
from ai_gateway.jobs import TranscriptionService, Worker
from ai_gateway.lifecycle import ModelManager
from ai_gateway.registry import DiarizationSpec, ModelRegistry, RegistryError
from ai_gateway.store import TranscriptionParams
from tests.conftest import REGISTRY_DATA
from tests.fakes import (
    FakeDiarizer,
    FakeOllama,
    FakeTranscriptionBackend,
    InMemoryActionStore,
    InMemoryCloudModelStore,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryGatewayStore,
    InMemoryKnowledgeStore,
    InMemoryModelStore,
    InMemoryProjectStore,
    InMemoryTranscriptionStore,
    InMemoryWebAccessStore,
    diarization_spec,
    empty_agent_store,
    empty_search_store,
    fake_encode,
)

DIAR_REGISTRY: dict[str, Any] = copy.deepcopy(REGISTRY_DATA)
DIAR_REGISTRY["models"]["speakers"] = {"backend": "sherpa-onnx", "threshold": 0.6}
DIAR_REGISTRY["default_diarization"] = "speakers"

PARAMS = TranscriptionParams(
    model="whisper-large-v3-turbo",
    language=None,
    prompt=None,
    temperature=0.0,
    word_timestamps=True,
)


def upload(name: str = "a.wav") -> UploadFile:
    return UploadFile(io.BytesIO(b"RIFFdata"), filename=name)


# --- метки и имена ------------------------------------------------------------------------


def test_label_turns_by_first_appearance():
    turns = [SpeakerTurn(5.0, 6.0, 2), SpeakerTurn(0.0, 1.0, 7), SpeakerTurn(1.0, 1.0, 9)]
    turns.append(SpeakerTurn(2.0, 3.0, 2))
    assert label_turns(turns) == [
        LabeledTurn(0.0, 1.0, "S1"),
        LabeledTurn(2.0, 3.0, "S2"),
        LabeledTurn(5.0, 6.0, "S2"),
    ]


def test_speakers_json_roundtrip():
    speakers = Speakers("m", [LabeledTurn(0.0, 1.5, "S1")], {"S1": "Иван"})
    assert speakers_from_json(speakers_json(speakers)) == speakers
    assert speakers_from_json({"turns": "мусор"}).turns == []


def test_apply_names():
    speakers = Speakers("m", [LabeledTurn(0, 1, "S1"), LabeledTurn(1, 2, "S2")], {"S2": "Пётр"})
    renamed = apply_names(speakers, {"S1": "  Иван ", "S2": ""})
    assert renamed.names == {"S1": "Иван"}
    assert apply_names(speakers, {"S1": "я" * 100}).names["S1"] == "я" * 60
    with pytest.raises(KeyError):
        apply_names(speakers, {"S9": "x"})


# --- реестр -------------------------------------------------------------------------------


def test_registry_diarization_model():
    registry = ModelRegistry.from_dict(copy.deepcopy(DIAR_REGISTRY), default_ttl=300)
    assert registry.default_diarization == "speakers"
    spec = registry.resolve(None, "diarization")
    assert isinstance(spec, DiarizationSpec)
    assert spec.ttl == 300 and spec.threshold == 0.6
    assert [s.name for s in registry.managed_specs()] == [
        "whisper-large-v3",
        "whisper-large-v3-turbo",
        "speakers",
    ]
    with pytest.raises(GatewayError) as exc:
        registry.resolve("speakers", "transcription")
    assert exc.value.code == "model_not_supported"


def test_registry_without_diarization():
    registry = ModelRegistry.from_dict(copy.deepcopy(REGISTRY_DATA), default_ttl=600)
    assert registry.default_diarization is None
    with pytest.raises(GatewayError) as exc:
        registry.resolve(None, "diarization")
    assert exc.value.code == "diarization_unavailable"


def test_registry_default_diarization_must_be_diarization_model():
    data = copy.deepcopy(DIAR_REGISTRY)
    data["default_diarization"] = "whisper-large-v3"
    with pytest.raises(RegistryError, match="не модель разметки"):
        ModelRegistry.from_dict(data, default_ttl=600)


# --- сервис и воркер ----------------------------------------------------------------------


@dataclass
class Env:
    store: InMemoryTranscriptionStore
    whisper: FakeTranscriptionBackend
    diarizer: FakeDiarizer
    files: DataDir
    service: TranscriptionService

    async def wait(self, predicate: Callable[[], bool], timeout: float = 3.0) -> None:
        async with asyncio.timeout(timeout):
            while not predicate():
                await asyncio.sleep(0.01)

    def diarization_status(self, tid: uuid.UUID) -> str | None:
        d = self.store.records[tid].diarization
        return None if d is None else d.status


@pytest.fixture
def make_env(tmp_path: Path) -> Callable[..., Env]:
    def _make(diarizer: FakeDiarizer | None = None, *, configured: bool = True) -> Env:
        whisper = FakeTranscriptionBackend()
        fake_diarizer = diarizer if diarizer is not None else FakeDiarizer()
        data = DIAR_REGISTRY if configured else REGISTRY_DATA
        registry = ModelRegistry.from_dict(copy.deepcopy(data), default_ttl=600)
        manager = ModelManager(
            registry.managed_specs(),
            lambda spec: fake_diarizer if isinstance(spec, DiarizationSpec) else whisper,
        )
        files = DataDir(tmp_path / "data")
        files.ensure()
        store = InMemoryTranscriptionStore()
        service = TranscriptionService(
            store,
            manager,
            files,
            max_upload_mb=1,
            encode=fake_encode,
            diarization_model=registry.default_diarization,
        )
        return Env(store, whisper, fake_diarizer, files, service)

    return _make


@pytest.fixture
async def worker_for() -> AsyncIterator[Callable[[Env], None]]:
    tasks: list[asyncio.Task[None]] = []

    def _start(env: Env) -> None:
        tasks.append(asyncio.create_task(Worker(env.service, env.store).run()))

    yield _start
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


async def done_record(env: Env) -> uuid.UUID:
    record = await env.service.submit(upload(), PARAMS, title=None)
    claim = await env.store.claim_work()
    assert claim is not None and claim.kind == "transcription"
    await env.service.execute(claim.record)
    return record.id


async def test_submit_with_diarization_runs_after_transcription(make_env, worker_for):
    env = make_env()
    worker_for(env)
    record = await env.service.submit(
        upload(), PARAMS, title=None, diarization=DiarizationOptions(num_speakers=2)
    )
    assert record.diarization is not None and record.diarization.status == "queued"
    await env.wait(lambda: env.diarization_status(record.id) == "done")
    done = env.store.records[record.id]
    assert done.status == "done"
    assert done.diarization is not None and done.diarization.speakers == 2
    assert env.diarizer.last_options == DiarizationOptions(num_speakers=2)
    # разметка идёт по сохранённому Opus, загрузка к этому времени удалена
    assert env.diarizer.last_audio_path == env.files.resolve(f"audio/{record.id}.webm")
    speakers = env.store.speakers[record.id]
    assert [t.speaker for t in speakers.turns] == ["S1", "S2"]
    assert speakers.model == "speakers"


async def test_submit_with_diarization_unavailable(make_env):
    env = make_env(configured=False)
    with pytest.raises(GatewayError) as exc:
        await env.service.submit(upload(), PARAMS, title=None, diarization=DiarizationOptions())
    assert exc.value.code == "diarization_unavailable"
    assert env.store.records == {}


async def test_claim_order_two_queues(make_env):
    env = make_env()
    first = await env.service.submit(upload(), PARAMS, title="1", diarization=DiarizationOptions())
    second = await env.service.submit(upload(), PARAMS, title="2")
    claim = await env.store.claim_work()
    assert claim is not None and (claim.kind, claim.record.id) == ("transcription", first.id)
    await env.service.execute(claim.record)
    # разметка первой записи запрошена раньше, чем создана вторая — она следующая
    claim = await env.store.claim_work()
    assert claim is not None and (claim.kind, claim.record.id) == ("diarization", first.id)
    await env.service.execute_diarization(claim.record)
    claim = await env.store.claim_work()
    assert claim is not None and (claim.kind, claim.record.id) == ("transcription", second.id)


async def test_failed_transcription_is_not_diarized(make_env):
    env = make_env()
    env.whisper.transcribe_error = RuntimeError("boom")
    options = DiarizationOptions()
    record = await env.service.submit(upload(), PARAMS, title=None, diarization=options)
    claim = await env.store.claim_work()
    assert claim is not None
    await env.service.execute(claim.record)
    assert env.store.records[record.id].status == "failed"
    assert await env.store.claim_work() is None


async def test_request_diarization_on_done_record(make_env, worker_for):
    env = make_env()
    tid = await done_record(env)
    worker_for(env)
    record = await env.service.request_diarization(tid, DiarizationOptions())
    assert record.diarization is not None and record.diarization.status == "queued"
    await env.wait(lambda: env.diarization_status(tid) == "done")
    # повторная разметка — с другим числом спикеров; имена сбрасываются
    env.store.speakers[tid] = apply_names(env.store.speakers[tid], {"S1": "Иван"})
    env.diarizer.turns = [SpeakerTurn(0.0, 1.0, 0)]
    await env.service.request_diarization(tid, DiarizationOptions(num_speakers=1))
    await env.wait(lambda: env.diarization_status(tid) == "done" and env.diarizer.calls == 2)
    assert env.store.speakers[tid].names == {}


async def test_request_diarization_errors(make_env):
    env = make_env()
    tid = await done_record(env)
    no_audio = await done_record(env)
    queued = await env.service.submit(upload(), PARAMS, title=None)
    with pytest.raises(GatewayError) as exc:
        await env.service.request_diarization(queued.id, DiarizationOptions())
    assert exc.value.code == "invalid_state"

    await env.service.request_diarization(tid, DiarizationOptions())
    with pytest.raises(GatewayError) as exc:
        await env.service.request_diarization(tid, DiarizationOptions())
    assert exc.value.code == "invalid_state"

    env.store._put(no_audio, audio_path=None)
    with pytest.raises(GatewayError) as exc:
        await env.service.request_diarization(no_audio, DiarizationOptions())
    assert (exc.value.status_code, exc.value.code) == (409, "audio_not_found")

    unconfigured = make_env(configured=False)
    with pytest.raises(GatewayError) as exc:
        await unconfigured.service.request_diarization(tid, DiarizationOptions())
    assert exc.value.code == "diarization_unavailable"


async def test_diarization_failure_keeps_transcript(make_env):
    env = make_env(FakeDiarizer(error=ValueError("bad")))
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    claim = await env.store.claim_work()
    assert claim is not None
    await env.service.execute_diarization(claim.record)
    record = env.store.records[tid]
    assert record.status == "done" and record.text
    assert record.diarization is not None
    assert (record.diarization.status, record.diarization.error) == (
        "failed",
        "Внутренняя ошибка разметки",
    )
    # повтор разрешён
    retried = await env.service.request_diarization(tid, DiarizationOptions())
    assert retried.diarization is not None and retried.diarization.status == "queued"


async def test_diarization_oom_message(make_env):
    env = make_env(FakeDiarizer(error=RuntimeError("CUDA failed: out of memory")))
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    claim = await env.store.claim_work()
    assert claim is not None
    await env.service.execute_diarization(claim.record)
    d = env.store.records[tid].diarization
    assert d is not None and d.error == "Модели speakers не хватило памяти"


async def test_diarization_missing_audio_file(make_env):
    env = make_env()
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    env.files.resolve(f"audio/{tid}.webm").unlink()
    claim = await env.store.claim_work()
    assert claim is not None
    await env.service.execute_diarization(claim.record)
    d = env.store.records[tid].diarization
    assert d is not None and (d.status, d.error) == ("failed", "Аудио для этой записи нет")


async def test_cancel_queued_diarization(make_env):
    env = make_env()
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    record = await env.service.cancel(tid)
    assert record.status == "done" and record.diarization is None


async def test_cancel_running_diarization_keeps_previous(make_env, worker_for):
    gate = threading.Event()
    env = make_env(FakeDiarizer(gate=gate, progress_steps=[0.4]))
    tid = await done_record(env)
    env.store.speakers[tid] = Speakers("old", [LabeledTurn(0, 1, "S1")])
    worker_for(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    await env.wait(lambda: env.diarization_status(tid) == "running")
    await env.wait(lambda: env.service.diarization_progress(env.store.records[tid]) == 0.4)
    await env.service.cancel(tid)
    await env.wait(lambda: env.diarization_status(tid) == "done")
    assert env.store.speakers[tid].model == "old"


async def test_cancel_when_nothing_active(make_env):
    env = make_env()
    tid = await done_record(env)
    with pytest.raises(GatewayError) as exc:
        await env.service.cancel(tid)
    assert exc.value.code == "invalid_state"


async def test_delete_during_diarization(make_env, worker_for):
    gate = threading.Event()
    env = make_env(FakeDiarizer(gate=gate))
    tid = await done_record(env)
    worker_for(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    await env.wait(lambda: env.diarization_status(tid) == "running")
    await env.service.delete(tid)
    assert tid not in env.store.records
    assert not env.files.resolve(f"audio/{tid}.webm").exists()


async def test_recover_requeues_running_diarization(make_env):
    env = make_env()
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    await env.store.claim_work()  # «упал» во время разметки
    await env.service.recover()
    assert env.diarization_status(tid) == "queued"


async def test_rename_and_clear_speakers(make_env):
    env = make_env()
    tid = await done_record(env)
    with pytest.raises(GatewayError) as exc:
        await env.service.rename_speakers(tid, {"S1": "Иван"})
    assert exc.value.code == "invalid_state"
    await env.service.request_diarization(tid, DiarizationOptions())
    claim = await env.store.claim_work()
    assert claim is not None
    await env.service.execute_diarization(claim.record)

    renamed = await env.service.rename_speakers(tid, {"S2": "Мария"})
    assert renamed.names == {"S2": "Мария"}
    assert env.store.speakers[tid].names == {"S2": "Мария"}
    with pytest.raises(GatewayError) as exc:
        await env.service.rename_speakers(tid, {"S7": "x"})
    assert (exc.value.code, exc.value.param) == ("speaker_not_found", "names")

    await env.service.clear_speakers(tid)
    assert env.store.records[tid].diarization is None
    assert tid not in env.store.speakers


async def test_clear_speakers_while_running(make_env):
    env = make_env()
    tid = await done_record(env)
    await env.service.request_diarization(tid, DiarizationOptions())
    with pytest.raises(GatewayError) as exc:
        await env.service.clear_speakers(tid)
    assert exc.value.code == "invalid_state"


# --- API ----------------------------------------------------------------------------------


@pytest.fixture
async def api(tmp_path: Path) -> AsyncIterator[tuple[httpx.AsyncClient, Env]]:
    whisper = FakeTranscriptionBackend()
    diarizer = FakeDiarizer()
    registry = ModelRegistry.from_dict(copy.deepcopy(DIAR_REGISTRY), default_ttl=600)
    manager = ModelManager(
        registry.managed_specs(),
        lambda spec: diarizer if isinstance(spec, DiarizationSpec) else whisper,
    )
    store = InMemoryTranscriptionStore()
    documents = InMemoryDocumentStore()
    conversations = InMemoryConversationStore(documents=documents)
    documents.conversations = conversations
    settings = Settings(
        _env_file=None, device="cpu", web_dir=tmp_path / "no-web", data_dir=tmp_path / "data"
    )
    from ai_gateway.backends.ollama import OllamaChatBackend

    chat = OllamaChatBackend("http://ollama", read_timeout=5, transport=FakeOllama().transport)
    projects = InMemoryProjectStore(empty_search_store())
    app = create_app(
        settings,
        registry=registry,
        manager=manager,
        chat_backend=chat,
        store=store,
        conversations=conversations,
        documents=documents,
        models_store=InMemoryModelStore(),
        cloud_store=InMemoryCloudModelStore(),
        gateway_store=InMemoryGatewayStore(),
        search_store=empty_search_store(),
        agent_store=empty_agent_store(),
        project_store=projects,
        action_store=InMemoryActionStore(store, projects),
        knowledge_store=InMemoryKnowledgeStore(projects),
        web_access=InMemoryWebAccessStore(),
    )
    async with app.router.lifespan_context(app):
        service: TranscriptionService = app.state.service
        service._encode = fake_encode
        env = Env(store, whisper, diarizer, service.files, service)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield client, env
    await chat.aclose()


async def wait_json(
    client: httpx.AsyncClient, tid: str, predicate: Callable[[dict[str, Any]], bool]
) -> dict[str, Any]:
    async with asyncio.timeout(3):
        while True:
            body: dict[str, Any] = (await client.get(f"/api/transcriptions/{tid}")).json()
            if predicate(body):
                return body
            await asyncio.sleep(0.02)


async def test_api_upload_with_diarization(api):
    client, _env = api
    response = await client.post(
        "/api/transcriptions",
        files={"file": ("a.wav", b"RIFFdata")},
        data={"diarize": "true", "num_speakers": "2"},
    )
    assert response.status_code == 202
    body = response.json()
    assert body["diarization"] == {
        "status": "queued",
        "error": None,
        "progress": None,
        "num_speakers": 2,
        "speakers": None,
    }
    done = await wait_json(
        client, body["id"], lambda b: (b["diarization"] or {}).get("status") == "done"
    )
    assert done["diarization"]["speakers"] == 2
    result = (await client.get(f"/api/transcriptions/{body['id']}/result")).json()
    assert result["speakers"]["turns"][0]["speaker"] == "S1"
    assert result["speakers"]["names"] == {}
    # остальные форматы не меняются
    srt = await client.get(f"/api/transcriptions/{body['id']}/result?format=srt")
    assert "S1" not in srt.text


async def test_api_upload_without_diarization_has_null(api):
    client, _env = api
    body = (await client.post("/api/transcriptions", files={"file": ("a.wav", b"RIFFdata")})).json()
    assert body["diarization"] is None
    done = await wait_json(client, body["id"], lambda b: b["status"] == "done")
    result = (await client.get(f"/api/transcriptions/{done['id']}/result")).json()
    assert "speakers" not in result


async def test_api_num_speakers_validation(api):
    client, _env = api
    response = await client.post(
        "/api/transcriptions",
        files={"file": ("a.wav", b"RIFFdata")},
        data={"diarize": "true", "num_speakers": "40"},
    )
    assert response.status_code == 400
    assert response.json()["error"]["param"] == "num_speakers"


async def test_api_diarize_rename_clear(api):
    client, _env = api
    body = (await client.post("/api/transcriptions", files={"file": ("a.wav", b"RIFFdata")})).json()
    tid = body["id"]
    await wait_json(client, tid, lambda b: b["status"] == "done")

    response = await client.post(f"/api/transcriptions/{tid}/diarize", json={"num_speakers": 3})
    assert response.status_code == 202
    assert response.json()["diarization"]["num_speakers"] == 3
    await wait_json(client, tid, lambda b: b["diarization"]["status"] == "done")

    response = await client.patch(
        f"/api/transcriptions/{tid}/speakers", json={"names": {"S1": "Иван"}}
    )
    assert response.status_code == 200
    assert response.json()["names"] == {"S1": "Иван"}
    result = (await client.get(f"/api/transcriptions/{tid}/result")).json()
    assert result["speakers"]["names"] == {"S1": "Иван"}

    response = await client.patch(
        f"/api/transcriptions/{tid}/speakers", json={"names": {"S9": "x"}}
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "speaker_not_found"

    assert (await client.delete(f"/api/transcriptions/{tid}/speakers")).status_code == 204
    assert (await client.get(f"/api/transcriptions/{tid}")).json()["diarization"] is None


async def test_api_diarize_without_body_and_errors(api):
    client, _env = api
    missing = await client.post(f"/api/transcriptions/{uuid.uuid4()}/diarize")
    assert missing.status_code == 404
    body = (await client.post("/api/transcriptions", files={"file": ("a.wav", b"RIFFdata")})).json()
    await wait_json(client, body["id"], lambda b: b["status"] == "done")
    response = await client.post(f"/api/transcriptions/{body['id']}/diarize")
    assert response.status_code == 202
    bad = await client.post(f"/api/transcriptions/{body['id']}/diarize", json={"num_speakers": 0})
    assert bad.status_code == 400


async def test_ui_config_default_diarization(api, make_client):
    client, _env = api
    assert (await client.get("/ui/config")).json()["default_diarization"] == "speakers"
    plain = await make_client()
    assert (await plain.get("/ui/config")).json()["default_diarization"] is None
    response = await plain.post(
        "/api/transcriptions", files={"file": ("a.wav", b"RIFFdata")}, data={"diarize": "true"}
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "diarization_unavailable"


def test_model_download_does_not_name_the_project(tmp_path, monkeypatch):
    seen: list[Any] = []

    def urlopen(request: Any, timeout: float) -> Any:
        seen.append(request)
        raise OSError("дальше не нужно")

    monkeypatch.setattr("urllib.request.urlopen", urlopen)
    with pytest.raises(OSError, match="дальше"):
        sherpa.ensure_models(diarization_spec(), tmp_path)
    [request] = seen
    assert "gateway" not in str(request.header_items()).lower()
