"""Тестовые двойники: управляемые часы и бэкенд распознавания без реальной модели."""

import asyncio
import hashlib
import json
import re
import struct
import threading
import uuid
from collections.abc import AsyncIterator, Callable, Collection, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

import httpx

from ai_gateway.actions import (
    CONFIRMED,
    ActionBoard,
    ActionChanges,
    ActionItem,
    ActionStatus,
    FoundAction,
    NewAction,
    ScannedRecord,
    Scope,
    settled,
)
from ai_gateway.agents.store import Material
from ai_gateway.backends.base import (
    DiarizationOptions,
    JsonObject,
    Segment,
    SpeakerTurn,
    TranscriptionCancelled,
    TranscriptionHooks,
    TranscriptionOptions,
    TranscriptionResult,
)
from ai_gateway.backends.openrouter import OpenRouterClient
from ai_gateway.cloud import CloudModel
from ai_gateway.conversations import (
    ChatSettings,
    Conversation,
    ConversationMeta,
    DocumentLink,
    ImportOrigin,
    Message,
    SearchLink,
    TranscriptionLink,
    from_out_of_range,
    source_ids,
)
from ai_gateway.conversations import ListItem as ConversationListItem
from ai_gateway.conversations import ListQuery as ConversationListQuery
from ai_gateway.conversations import Page as ConversationPage
from ai_gateway.diarization import DIARIZATION_ACTIVE, Diarization, Speakers, renamed
from ai_gateway.documents import (
    Document,
    DocumentFormat,
    DocumentListItem,
    DocumentListQuery,
    DocumentMeta,
    DocumentPage,
)
from ai_gateway.edits import EditTarget, apply_edit
from ai_gateway.errors import (
    conversation_conflict,
    conversation_exists,
    conversation_not_found,
    database_unavailable,
    document_conflict,
    document_not_found,
    invalid_state,
    knowledge_conflict,
    knowledge_not_found,
    knowledge_queue_full,
    linked_transcription_not_found,
    project_not_found,
    transcription_conflict,
)
from ai_gateway.gateways import Gateway, GatewayModel
from ai_gateway.gpu import Gpu
from ai_gateway.installed import CheckResult, InstalledModel
from ai_gateway.knowledge import (
    MAX_PENDING,
    SECTIONS,
    NewProposal,
    Proposal,
    Sections,
    Version,
    by_title,
)
from ai_gateway.knowledge import Page as KnowledgePage
from ai_gateway.projects import (
    ItemRef,
    Project,
    ProjectChanges,
    ProjectFields,
    ProjectMaterial,
    by_name,
)
from ai_gateway.reasoning import ReasoningEffort
from ai_gateway.registry import DiarizationSpec, WhisperSpec
from ai_gateway.search.chunks import Chunk
from ai_gateway.search.ranking import ChunkKey
from ai_gateway.search.store import (
    FailedSource,
    FoundChunk,
    IndexStatus,
    MaterialKind,
    SourceKind,
    StaleSource,
    VectorRow,
    VectorSource,
)
from ai_gateway.search.vectors import pack
from ai_gateway.store import (
    Claim,
    Cursor,
    EditState,
    ListItem,
    ListQuery,
    NewTranscription,
    Page,
    Status,
    TranscriptionParams,
    TranscriptionRecord,
)
from ai_gateway.web_search.fetch import PageFetcher
from ai_gateway.web_search.searx import SearxClient
from ai_gateway.web_search.service import READ_SECONDS, WebSearch


class FakeClock:
    """Монотонные часы, которые двигаются только вручную."""

    def __init__(self, now: float = 0.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def make_result(text: str = "привет мир") -> TranscriptionResult:
    segment = Segment(
        id=0,
        start=0.0,
        end=1.0,
        text=f" {text}",
        avg_logprob=-0.1,
        compression_ratio=1.0,
        no_speech_prob=0.0,
        temperature=0.0,
    )
    return TranscriptionResult(text=text, language="ru", duration=1.0, segments=[segment])


def spec(name: str = "m", ttl: int = 600, max_concurrency: int = 1) -> WhisperSpec:
    return WhisperSpec(
        name=name, backend="whisper", model="tiny", ttl=ttl, max_concurrency=max_concurrency
    )


class FakeTranscriptionBackend:
    """Бэкенд с счётчиками вызовов и внедряемыми ошибками."""

    def __init__(
        self,
        result: TranscriptionResult | None = None,
        *,
        load_error: Exception | None = None,
        transcribe_error: Exception | None = None,
        load_gate: threading.Event | None = None,
        transcribe_gate: threading.Event | None = None,
        progress_steps: list[float] | None = None,
        early_segments: list[Segment] | None = None,
    ) -> None:
        # сегменты, готовые до ворот: их видно, пока распознавание идёт
        self.early_segments = early_segments or []
        self.result = result if result is not None else make_result()
        self.load_error = load_error
        self.transcribe_error = transcribe_error
        self.load_gate = load_gate
        # transcribe ждёт gate (проверяя should_stop каждые 10 мс), до этого сообщив progress_steps
        self.transcribe_gate = transcribe_gate
        self.progress_steps = progress_steps or []
        self.transcribe_calls = 0
        self.transcribe_started = threading.Event()
        self.load_calls = 0
        self.unload_calls = 0
        self.last_options: TranscriptionOptions | None = None
        self.last_audio_path: Path | None = None
        self._loaded = False
        self.load_done = threading.Event()

    @property
    def loaded(self) -> bool:
        return self._loaded

    def load(self) -> None:
        self.load_calls += 1
        if self.load_gate is not None and not self.load_gate.wait(timeout=5):
            raise TimeoutError("load_gate не открыт")
        if self.load_error is not None:
            raise self.load_error
        self._loaded = True
        self.load_done.set()

    def unload(self) -> None:
        self.unload_calls += 1
        self._loaded = False

    def transcribe(
        self,
        audio_path: Path,
        options: TranscriptionOptions,
        hooks: TranscriptionHooks | None = None,
    ) -> TranscriptionResult:
        self.transcribe_calls += 1
        self.last_audio_path = audio_path
        self.last_options = options
        self.transcribe_started.set()
        if hooks is not None:
            for segment in self.early_segments:
                hooks.on_segment(segment)
            for step in self.progress_steps:
                hooks.on_progress(step)
        if self.transcribe_gate is not None:
            while not self.transcribe_gate.wait(timeout=0.01):
                if hooks is not None and hooks.should_stop():
                    raise TranscriptionCancelled
        if hooks is not None and hooks.should_stop():
            raise TranscriptionCancelled
        if self.transcribe_error is not None:
            raise self.transcribe_error
        return self.result


class FakeDiarizer:
    """Бэкенд разметки: отдаёт заданные реплики; ворота и ошибки — как у распознавания."""

    def __init__(
        self,
        turns: list[SpeakerTurn] | None = None,
        *,
        error: Exception | None = None,
        gate: threading.Event | None = None,
        progress_steps: list[float] | None = None,
    ) -> None:
        self.turns = (
            turns if turns is not None else [SpeakerTurn(0.0, 0.5, 7), SpeakerTurn(0.5, 1.0, 3)]
        )
        self.error = error
        self.gate = gate
        self.progress_steps = progress_steps or []
        self.calls = 0
        self.started = threading.Event()
        self.last_options: DiarizationOptions | None = None
        self.last_audio_path: Path | None = None
        self._loaded = False

    @property
    def loaded(self) -> bool:
        return self._loaded

    def load(self) -> None:
        self._loaded = True

    def unload(self) -> None:
        self._loaded = False

    def diarize(
        self,
        audio_path: Path,
        options: DiarizationOptions,
        hooks: TranscriptionHooks | None = None,
    ) -> list[SpeakerTurn]:
        self.calls += 1
        self.last_audio_path = audio_path
        self.last_options = options
        self.started.set()
        if hooks is not None:
            for step in self.progress_steps:
                hooks.on_progress(step)
        if self.gate is not None:
            while not self.gate.wait(timeout=0.01):
                if hooks is not None and hooks.should_stop():
                    raise TranscriptionCancelled
        if hooks is not None and hooks.should_stop():
            raise TranscriptionCancelled
        if self.error is not None:
            raise self.error
        return self.turns


def diarization_spec(name: str = "speakers", ttl: int = 600) -> DiarizationSpec:
    return DiarizationSpec(name=name, backend="sherpa-onnx", ttl=ttl)


class FakeLoadableBackend:
    """Бэкенд без transcribe (например, будущая чат-модель)."""

    def __init__(self) -> None:
        self.load_calls = 0
        self._loaded = False

    @property
    def loaded(self) -> bool:
        return self._loaded

    def load(self) -> None:
        self.load_calls += 1
        self._loaded = True

    def unload(self) -> None:
        self._loaded = False


FIXTURES_DIR = Path(__file__).parent / "fixtures" / "ollama"


class TrackingStream(httpx.AsyncByteStream):
    """SSE-поток кусками по 64 байта с признаком закрытия и обрывом после N кусков."""

    def __init__(self, data: bytes, *, fail_after: int | None = None) -> None:
        self.data = data
        self.fail_after = fail_after
        self.closed = False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for number, start in enumerate(range(0, len(self.data), 64)):
            if self.fail_after is not None and number >= self.fail_after:
                raise httpx.RemoteProtocolError("поток оборван")
            yield self.data[start : start + 64]

    async def aclose(self) -> None:
        self.closed = True


def load_ollama_fixture(name: str) -> httpx.Response:
    """Ответ Ollama из `tests/fixtures/ollama/<name>.json|.sse`."""
    json_path = FIXTURES_DIR / f"{name}.json"
    if json_path.exists():
        recorded = json.loads(json_path.read_text(encoding="utf-8"))
        status = recorded["status"]
        body = recorded["body"]
        if isinstance(body, str):
            return httpx.Response(status, text=body)
        return httpx.Response(status, json=body)
    data = (FIXTURES_DIR / f"{name}.sse").read_bytes()
    return httpx.Response(
        200, headers={"content-type": "text/event-stream"}, stream=TrackingStream(data)
    )


def parse_sse(data: bytes) -> list[JsonObject]:
    """Разбор SSE-фикстуры в JSON-чанки (без `[DONE]`)."""
    chunks: list[JsonObject] = []
    for line in data.decode("utf-8").splitlines():
        if line.startswith("data:"):
            payload = line.removeprefix("data:").strip()
            if payload and payload != "[DONE]":
                chunks.append(json.loads(payload))
    return chunks


# темы поддельной модели поиска: слова одной темы дают близкие векторы
FAKE_TOPICS = (("срок", "запуск", "выкат", "март"), ("кош", "живот", "корм"), ("бюджет", "деньг"))


def fake_vector(text: str) -> list[float]:
    """Вектор по темам; последние числа различают тексты внутри одной темы."""
    lowered = text.lower()
    topics = [float(sum(lowered.count(w) for w in words)) for words in FAKE_TOPICS]
    digest = hashlib.sha256(text.encode()).digest()
    return [*topics, digest[0] / 2550, digest[1] / 2550 + 0.01]


class FakeOllama:
    """Фейк Ollama поверх `httpx.MockTransport` с очередью ответов."""

    def __init__(self, *, up: bool = True) -> None:
        self.up = up
        self.requests: list[JsonObject] = []
        # `/api/embed` (этап 11): запросы целиком и ответ вместо векторов
        self.embed_requests: list[JsonObject] = []
        self.embed_error: httpx.Response | Exception | None = None
        self._queue: list[httpx.Response | Exception] = []
        self.transport = httpx.MockTransport(self._handle)

    @property
    def embedded(self) -> list[object]:
        """Тексты, для которых считали векторы, — по запросам."""
        return [r["input"] for r in self.embed_requests]

    def queue(self, item: httpx.Response | Exception) -> None:
        self._queue.append(item)

    def queue_fixture(self, name: str) -> None:
        self.queue(load_ollama_fixture(name))

    def _handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/version":
            if not self.up:
                raise httpx.ConnectError("Ollama недоступна", request=request)
            return httpx.Response(200, json={"version": "test"})
        if request.url.path == "/api/embed":
            body = json.loads(request.content)
            self.embed_requests.append(body)
            if isinstance(self.embed_error, Exception):
                raise self.embed_error
            if self.embed_error is not None:
                return self.embed_error
            vectors = [fake_vector(text) for text in body["input"]]
            return httpx.Response(
                200, json={"embeddings": vectors, "prompt_eval_count": len(vectors)}
            )
        if request.url.path == "/v1/chat/completions":
            self.requests.append(json.loads(request.content))
            if not self._queue:
                raise httpx.ConnectError("очередь ответов пуста", request=request)
            item = self._queue.pop(0)
            if isinstance(item, Exception):
                raise item
            return item
        return httpx.Response(404)


def new_transcription(
    title: str = "Планёрка", status: Literal["queued", "running"] = "running"
) -> NewTranscription:
    return NewTranscription(
        id=uuid.uuid4(),
        status=status,
        source="ui",
        title=title,
        filename="a.wav",
        params=TranscriptionParams("m", "ru", None, 0.0, True),
        upload_path="uploads/a.wav",
    )


class InMemoryTranscriptionStore:
    """`TranscriptionStore` в памяти: та же семантика переходов; поиск — подстрока."""

    def __init__(self) -> None:
        self.records: dict[uuid.UUID, TranscriptionRecord] = {}
        self.results: dict[uuid.UUID, TranscriptionResult] = {}
        self.speakers: dict[uuid.UUID, Speakers] = {}
        self.diarization_requested: dict[uuid.UUID, datetime] = {}
        self.revisions: dict[uuid.UUID, int] = {}
        self.originals: dict[uuid.UUID, TranscriptionResult] = {}
        # связывается в conftest: каскадное удаление вопросов к записи (этап 9)
        self.conversations: InMemoryConversationStore | None = None
        # подключает `InMemoryActionStore`: принятые задачи переживают запись (этап 17)
        self.before_delete: Callable[[uuid.UUID], None] = lambda _tid: None
        self.after_rename: Callable[[uuid.UUID, dict[str, str]], None] = lambda _tid, _names: None
        self.available = True
        self._tick = 0

    def _now(self) -> datetime:
        # строго возрастающее время: порядок записей детерминирован
        self._tick += 1
        return datetime(2026, 11, 4, tzinfo=UTC) + timedelta(microseconds=self._tick)

    def _check(self) -> None:
        if not self.available:
            raise database_unavailable()

    def _put(self, tid: uuid.UUID, **changes: Any) -> TranscriptionRecord:
        record = replace(self.records[tid], **changes)
        self.records[tid] = record
        return record

    async def create(self, new: NewTranscription) -> TranscriptionRecord:
        self._check()
        now = self._now()
        record = TranscriptionRecord(
            id=new.id,
            status=new.status,
            source=new.source,
            title=new.title,
            filename=new.filename,
            params=new.params,
            upload_path=new.upload_path,
            audio_path=None,
            audio_bytes=None,
            language=None,
            duration=None,
            text=None,
            error_code=None,
            error_message=None,
            created_at=now,
            started_at=now if new.status == "running" else None,
            finished_at=None,
            diarization=(
                None
                if new.diarization is None
                else Diarization("queued", None, new.diarization.num_speakers, None)
            ),
        )
        self.records[new.id] = record
        if new.diarization is not None:
            self.diarization_requested[new.id] = now
        return record

    async def get(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        self._check()
        return self.records.get(tid)

    async def get_result(self, tid: uuid.UUID) -> TranscriptionResult | None:
        self._check()
        return self.results.get(tid) if tid in self.records else None

    async def list(self, query: ListQuery) -> Page:
        self._check()
        records = sorted(self.records.values(), key=lambda r: (r.created_at, r.id), reverse=True)
        if query.q:
            needle = query.q.lower()
            records = [
                r for r in records if needle in r.title.lower() or needle in (r.text or "").lower()
            ]
        if query.status is not None:
            records = [r for r in records if r.status == query.status]
        if query.before is not None:
            bound = (query.before.created_at, query.before.id)
            records = [r for r in records if (r.created_at, r.id) < bound]
        limit = max(1, min(query.limit, 100))
        page = records[:limit]
        has_more = len(records) > limit
        last = page[-1] if page else None
        return Page(
            items=[ListItem(record=r) for r in page],
            next=Cursor(created_at=last.created_at, id=last.id) if has_more and last else None,
        )

    async def claim_next(self) -> TranscriptionRecord | None:
        self._check()
        queued = sorted(
            (r for r in self.records.values() if r.status == "queued"),
            key=lambda r: (r.created_at, r.id),
        )
        if not queued:
            return None
        return self._put(queued[0].id, status="running", started_at=self._now())

    async def finish(
        self,
        tid: uuid.UUID,
        result: TranscriptionResult,
        audio_path: str | None,
        audio_bytes: int | None,
    ) -> None:
        self._check()
        record = self.records.get(tid)
        if record is None or record.status != "running":
            return
        self._put(
            tid,
            status="done",
            upload_path=None,
            audio_path=audio_path,
            audio_bytes=audio_bytes,
            language=result.language,
            duration=result.duration,
            text=result.text,
            finished_at=self._now(),
        )
        self.results[tid] = result

    async def _final(
        self,
        tid: uuid.UUID,
        status: Status,
        code: str | None,
        message: str | None,
        keep_upload: bool,
    ) -> None:
        self._check()
        record = self.records.get(tid)
        if record is None or record.status not in ("queued", "running"):
            return
        self._put(
            tid,
            status=status,
            error_code=code,
            error_message=message,
            finished_at=self._now(),
            upload_path=record.upload_path if keep_upload else None,
        )

    async def fail(
        self, tid: uuid.UUID, code: str, message: str, *, keep_upload: bool = True
    ) -> None:
        await self._final(tid, "failed", code, message, keep_upload)

    async def cancel(self, tid: uuid.UUID, *, keep_upload: bool = True) -> None:
        await self._final(tid, "cancelled", None, None, keep_upload)

    async def requeue(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        self._check()
        record = self.records.get(tid)
        if (
            record is None
            or record.status not in ("failed", "cancelled")
            or record.upload_path is None
        ):
            return None
        return self._put(
            tid,
            status="queued",
            error_code=None,
            error_message=None,
            started_at=None,
            finished_at=None,
        )

    async def requeue_running(self) -> int:
        self._check()
        running = [r.id for r in self.records.values() if r.status == "running"]
        for tid in running:
            self._put(tid, status="queued", started_at=None)
        diarizing = [r for r in self.records.values() if self._diarization_is(r, "running")]
        for r in diarizing:
            self._set_diarization(r.id, "queued")
        return len(running) + len(diarizing)

    # --- разметка спикеров -------------------------------------------------------------

    @staticmethod
    def _diarization_is(record: TranscriptionRecord, *statuses: str) -> bool:
        return record.diarization is not None and record.diarization.status in statuses

    def _set_diarization(
        self,
        tid: uuid.UUID,
        status: Any,
        *,
        error: str | None = None,
        num_speakers: Any = "keep",
        speakers: Any = "keep",
    ) -> TranscriptionRecord:
        old = self.records[tid].diarization
        if status is None:
            return self._put(tid, diarization=None)
        return self._put(
            tid,
            diarization=Diarization(
                status,
                error,
                (old.num_speakers if old else None) if num_speakers == "keep" else num_speakers,
                (old.speakers if old else None) if speakers == "keep" else speakers,
            ),
        )

    async def claim_diarization(self) -> TranscriptionRecord | None:
        self._check()
        queued = sorted(
            (
                r
                for r in self.records.values()
                if r.status == "done" and self._diarization_is(r, "queued")
            ),
            key=lambda r: (self.diarization_requested[r.id], r.id),
        )
        if not queued:
            return None
        return self._set_diarization(queued[0].id, "running")

    async def claim_work(self) -> Claim | None:
        self._check()
        transcriptions = [r.created_at for r in self.records.values() if r.status == "queued"]
        diarizations = [
            self.diarization_requested[r.id]
            for r in self.records.values()
            if r.status == "done" and self._diarization_is(r, "queued")
        ]
        if diarizations and (not transcriptions or min(diarizations) <= min(transcriptions)):
            record = await self.claim_diarization()
            if record is not None:
                return Claim("diarization", record)
        claimed = await self.claim_next()
        return None if claimed is None else Claim("transcription", claimed)

    async def request_diarization(
        self, tid: uuid.UUID, options: DiarizationOptions
    ) -> TranscriptionRecord | None:
        self._check()
        record = self.records.get(tid)
        if record is None or record.status != "done":
            return None
        if self._diarization_is(record, *DIARIZATION_ACTIVE):
            return None
        self.diarization_requested[tid] = self._now()
        return self._set_diarization(tid, "queued", num_speakers=options.num_speakers)

    async def finish_diarization(self, tid: uuid.UUID, speakers: Speakers) -> None:
        self._check()
        record = self.records.get(tid)
        if record is None or not self._diarization_is(record, "running"):
            return
        self.speakers[tid] = speakers
        self._set_diarization(tid, "done", speakers=len(speakers.labels))

    async def fail_diarization(self, tid: uuid.UUID, message: str) -> None:
        self._check()
        record = self.records.get(tid)
        if record is not None and self._diarization_is(record, *DIARIZATION_ACTIVE):
            self._set_diarization(tid, "failed", error=message)

    async def cancel_diarization(self, tid: uuid.UUID) -> None:
        self._check()
        record = self.records.get(tid)
        if record is not None and self._diarization_is(record, *DIARIZATION_ACTIVE):
            self._set_diarization(tid, "done" if tid in self.speakers else None)

    async def get_speakers(self, tid: uuid.UUID) -> Speakers | None:
        self._check()
        return self.speakers.get(tid)

    async def save_speakers(self, tid: uuid.UUID, speakers: Speakers) -> bool:
        self._check()
        if tid not in self.speakers:
            return False
        before, self.speakers[tid] = self.speakers[tid], speakers
        self.after_rename(tid, renamed(before, speakers))
        return True

    async def clear_speakers(self, tid: uuid.UUID) -> bool:
        self._check()
        record = self.records.get(tid)
        if record is None or self._diarization_is(record, *DIARIZATION_ACTIVE):
            return False
        self.speakers.pop(tid, None)
        self._put(tid, diarization=None)
        return True

    # --- правка текста ------------------------------------------------------------------

    async def get_edit_state(self, tid: uuid.UUID) -> EditState | None:
        self._check()
        if tid not in self.results:
            return None
        return EditState(self.revisions.get(tid, 0), tid in self.originals)

    def _write_result(self, tid: uuid.UUID, result: TranscriptionResult) -> None:
        self.results[tid] = result
        self.revisions[tid] = self.revisions.get(tid, 0) + 1
        self._put(tid, text=result.text)

    async def edit_result(
        self, tid: uuid.UUID, revision: int, target: EditTarget, text: str
    ) -> bool:
        self._check()
        if tid not in self.results:
            return False
        if self.revisions.get(tid, 0) != revision:
            raise transcription_conflict()
        before = self.results[tid]
        edited = apply_edit(before, target, text)
        self.originals.setdefault(tid, before)
        self._write_result(tid, edited)
        return True

    async def reset_result(self, tid: uuid.UUID, revision: int) -> bool:
        self._check()
        if tid not in self.results:
            return False
        if self.revisions.get(tid, 0) != revision:
            raise transcription_conflict()
        if tid not in self.originals:
            raise invalid_state("Текст записи не правили")
        self._write_result(tid, self.originals.pop(tid))
        return True

    async def rename(self, tid: uuid.UUID, title: str) -> TranscriptionRecord | None:
        self._check()
        return self._put(tid, title=title) if tid in self.records else None

    async def delete(self, tid: uuid.UUID) -> TranscriptionRecord | None:
        self._check()
        self.before_delete(tid)
        self.results.pop(tid, None)
        self.speakers.pop(tid, None)
        if self.conversations is not None:
            store = self.conversations.conversations
            for cid in [c for c, v in store.items() if v.meta.transcription_id == tid]:
                del store[cid]
        return self.records.pop(tid, None)

    async def queue_position(self, tid: uuid.UUID) -> int | None:
        self._check()
        record = self.records.get(tid)
        if record is None or record.status != "queued":
            return None
        ahead = [
            r
            for r in self.records.values()
            if r.status == "queued" and (r.created_at, r.id) < (record.created_at, record.id)
        ]
        return 1 + len(ahead)

    async def counts(self) -> dict[Status, int]:
        self._check()
        counts: dict[Status, int] = {}
        for record in self.records.values():
            counts[record.status] = counts.get(record.status, 0) + 1
        return counts

    async def file_paths(self) -> set[str]:
        self._check()
        return {
            path
            for r in self.records.values()
            for path in (r.upload_path, r.audio_path)
            if path is not None
        }

    async def ping(self) -> bool:
        return self.available


def fake_encode(_src: Path, dst: Path) -> int:
    """Вместо encode_opus в API-тестах: пишет 4 байта «аудио»."""
    dst.write_bytes(b"opus")
    return 4


class InMemoryConversationStore:
    """`ConversationStore` в памяти: та же семантика `replace_tail`; поиск — подстрока."""

    def __init__(
        self,
        documents: "InMemoryDocumentStore | None" = None,
        transcriptions: InMemoryTranscriptionStore | None = None,
    ) -> None:
        # записи для проверки привязки вопросов (этап 9)
        self.transcriptions = transcriptions
        # документы для проверки привязки вопросов (этап 6)
        self.documents = documents
        # страницы — источники ответов (этап 18)
        self.knowledge: InMemoryKnowledgeStore | None = None
        self.conversations: dict[uuid.UUID, Conversation] = {}
        # (source, id) импортированного диалога (этап 6.3) → его id; удаление пару освобождает
        self.imported: dict[tuple[str, str], uuid.UUID] = {}
        self.available = True
        self._tick = 0

    def _now(self) -> datetime:
        # строго возрастающее время: порядок списка детерминирован
        self._tick += 1
        return datetime(2026, 11, 8, tzinfo=UTC) + timedelta(microseconds=self._tick)

    def _check(self) -> None:
        if not self.available:
            raise database_unavailable()

    async def create(
        self,
        title: str,
        settings: ChatSettings,
        messages: Sequence[Message],
        document: DocumentLink | None = None,
        imported: ImportOrigin | None = None,
        transcription: TranscriptionLink | None = None,
        search: SearchLink | None = None,
    ) -> Conversation:
        self._check()
        if transcription is not None and (
            self.transcriptions is None or transcription.id not in self.transcriptions.records
        ):
            raise linked_transcription_not_found()
        link = document or transcription or search
        if document is not None and (
            self.documents is None or document.id not in self.documents.documents
        ):
            raise document_not_found("document.id")
        if imported is not None:
            if (imported.source, imported.id) in self.imported:
                raise conversation_exists()
        now = self._now()
        meta = ConversationMeta(
            id=uuid.uuid4(),
            title=title,
            settings=settings,
            revision=0,
            message_count=len(messages),
            created_at=now if imported is None else imported.created_at,
            updated_at=now if imported is None else imported.updated_at,
            document_id=None if document is None else document.id,
            quote=None if document is None else document.quote,
            context=None if link is None else link.context,
            transcription_id=None if transcription is None else transcription.id,
            sources=None if search is None else search.sources,
        )
        conversation = Conversation(meta=meta, messages=tuple(messages))
        self.conversations[meta.id] = conversation
        if imported is not None:
            self.imported[(imported.source, imported.id)] = meta.id
        return conversation

    async def get(self, cid: uuid.UUID) -> Conversation | None:
        self._check()
        conversation = self.conversations.get(cid)
        if conversation is None or conversation.meta.sources is None:
            return conversation
        alive = {*self.conversations}
        alive |= set() if self.documents is None else {*self.documents.documents}
        alive |= set() if self.transcriptions is None else {*self.transcriptions.records}
        alive |= set() if self.knowledge is None else {*self.knowledge._pages}
        return replace(conversation, deleted=source_ids(conversation.meta.sources) - alive)

    async def list(self, query: ConversationListQuery) -> ConversationPage:
        self._check()
        found = sorted(
            self.conversations.values(),
            key=lambda c: (c.meta.updated_at, c.meta.id),
            reverse=True,
        )
        items: list[ConversationListItem] = []
        for conversation in found:
            meta = conversation.meta
            linked = (meta.document_id, meta.transcription_id, meta.sources is not None)
            if linked != (query.document, query.transcription, query.search):
                continue
            if query.before is not None and (meta.updated_at, meta.id) >= query.before:
                continue
            snippet = None
            if query.q:
                needle = query.q.lower()
                matched = [m.text for m in conversation.messages if needle in m.text.lower()]
                if needle not in meta.title.lower() and not matched:
                    continue
                snippet = matched[0] if matched else None
            items.append(ConversationListItem(meta=meta, snippet=snippet))
        page = items[: query.limit]
        last = page[-1].meta if len(items) > query.limit else None
        return ConversationPage(
            items=page, next=None if last is None else (last.updated_at, last.id)
        )

    async def update_meta(
        self,
        cid: uuid.UUID,
        *,
        title: str | None = None,
        settings: ChatSettings | None = None,
    ) -> ConversationMeta | None:
        self._check()
        conversation = self.conversations.get(cid)
        if conversation is None:
            return None
        meta = replace(
            conversation.meta,
            title=conversation.meta.title if title is None else title,
            settings=conversation.meta.settings if settings is None else settings,
        )
        self.conversations[cid] = replace(conversation, meta=meta)
        return meta

    async def replace_tail(
        self, cid: uuid.UUID, *, revision: int, start: int, messages: Sequence[Message]
    ) -> ConversationMeta:
        self._check()
        conversation = self.conversations.get(cid)
        if conversation is None:
            raise conversation_not_found()
        if conversation.meta.revision != revision:
            raise conversation_conflict()
        if start > len(conversation.messages):
            raise from_out_of_range(len(conversation.messages))
        kept = conversation.messages[:start] + tuple(messages)
        meta = replace(
            conversation.meta,
            revision=revision + 1,
            message_count=len(kept),
            updated_at=self._now(),
        )
        self.conversations[cid] = Conversation(meta=meta, messages=kept)
        return meta

    async def delete(self, cid: uuid.UUID) -> bool:
        self._check()
        self.imported = {k: v for k, v in self.imported.items() if v != cid}
        return self.conversations.pop(cid, None) is not None


class InMemoryDocumentStore:
    """`DocumentStore` в памяти; поиск — подстрока. Вопросы — в связанном хранилище диалогов."""

    def __init__(self) -> None:
        self.documents: dict[uuid.UUID, Document] = {}
        # связывается в conftest: question_count и каскадное удаление вопросов
        self.conversations: InMemoryConversationStore | None = None
        self.available = True
        self._tick = 0

    def _now(self) -> datetime:
        self._tick += 1
        return datetime(2026, 11, 15, tzinfo=UTC) + timedelta(microseconds=self._tick)

    def _check(self) -> None:
        if not self.available:
            raise database_unavailable()

    def _questions(self, did: uuid.UUID) -> int:
        if self.conversations is None:
            return 0
        return len(
            [c for c in self.conversations.conversations.values() if c.meta.document_id == did]
        )

    def _fresh(self, document: Document) -> Document:
        meta = replace(document.meta, question_count=self._questions(document.meta.id))
        return replace(document, meta=meta)

    async def create(
        self, title: str, filename: str, format: DocumentFormat, text: str
    ) -> Document:
        self._check()
        now = self._now()
        meta = DocumentMeta(
            id=uuid.uuid4(),
            title=title,
            filename=filename,
            format=format,
            chars=len(text),
            revision=0,
            question_count=0,
            created_at=now,
            updated_at=now,
        )
        document = Document(meta=meta, text=text)
        self.documents[meta.id] = document
        return document

    async def get(self, did: uuid.UUID) -> Document | None:
        self._check()
        document = self.documents.get(did)
        return None if document is None else self._fresh(document)

    async def list(self, query: DocumentListQuery) -> DocumentPage:
        self._check()
        found = sorted(
            (self._fresh(d) for d in self.documents.values()),
            key=lambda d: (d.meta.updated_at, d.meta.id),
            reverse=True,
        )
        items: list[DocumentListItem] = []
        for document in found:
            meta = document.meta
            if query.before is not None and (meta.updated_at, meta.id) >= query.before:
                continue
            snippet = None
            if query.q:
                needle = query.q.lower()
                in_text = needle in document.text.lower()
                if needle not in meta.title.lower() and not in_text:
                    continue
                snippet = document.text if in_text else None
            items.append(DocumentListItem(meta=meta, snippet=snippet))
        page = items[: query.limit]
        last = page[-1].meta if len(items) > query.limit else None
        return DocumentPage(items=page, next=None if last is None else (last.updated_at, last.id))

    async def rename(self, did: uuid.UUID, title: str, filename: str) -> DocumentMeta | None:
        self._check()
        document = self.documents.get(did)
        if document is None:
            return None
        meta = replace(document.meta, title=title, filename=filename, updated_at=self._now())
        self.documents[did] = replace(document, meta=meta)
        return self._fresh(self.documents[did]).meta

    async def write_text(self, did: uuid.UUID, *, revision: int, text: str) -> DocumentMeta:
        self._check()
        document = self.documents.get(did)
        if document is None:
            raise document_not_found()
        if document.meta.revision != revision:
            raise document_conflict()
        meta = replace(
            document.meta, chars=len(text), revision=revision + 1, updated_at=self._now()
        )
        self.documents[did] = Document(meta=meta, text=text)
        return self._fresh(self.documents[did]).meta

    async def delete(self, did: uuid.UUID) -> bool:
        self._check()
        if self.documents.pop(did, None) is None:
            return False
        if self.conversations is not None:
            store = self.conversations.conversations
            for cid in [c for c, v in store.items() if v.meta.document_id == did]:
                del store[cid]
        return True


class InMemoryModelStore:
    """`ModelStore` в памяти (этап 12)."""

    def __init__(self) -> None:
        self.models: dict[str, InstalledModel] = {}

    async def list(self) -> list[InstalledModel]:
        return list(self.models.values())

    async def add(self, model: InstalledModel) -> None:
        self.models[model.name] = model

    async def set_context(self, name: str, context_length: int, expected_bytes: int | None) -> None:
        self.models[name] = replace(
            self.models[name],
            context_length=context_length,
            expected_bytes=expected_bytes,
            check=None,
        )

    async def set_check(self, name: str, check: CheckResult) -> None:
        self.models[name] = replace(self.models[name], check=check)

    async def delete(self, name: str) -> None:
        self.models.pop(name, None)


class FakeOllamaServer:
    """API управления Ollama с состоянием: модели, файлы, память видеокарты (этап 12)."""

    def __init__(self) -> None:
        self.up = True
        self.models: dict[str, JsonObject] = {
            "gemma4:12b": {"size": 8_000_000_000, "num_ctx": None, "info": {}}
        }
        self.loaded: list[str] = []
        self.blobs: set[str] = set()
        # что отвечает `/api/pull`: события; None — успех
        self.pull_error: str | None = None
        self.pull_gate: asyncio.Event | None = None
        self.load_error: str | None = None
        self.used_mb = 2300
        self.model_mb = 6000
        self.created: list[JsonObject] = []
        # как рассуждает модель; старая Ollama этого не сообщает
        self.thinking: dict[str, JsonObject] = {}
        self.transport = httpx.MockTransport(self._handle)

    async def gpu(self) -> Gpu | None:
        return Gpu("RTX", 16303, self.used_mb + self.model_mb * len(self.loaded))

    async def _events(self, model: str) -> AsyncIterator[bytes]:
        digest = "sha256:" + "a" * 64
        half = {"status": "pulling", "digest": digest, "total": 1000, "completed": 500}
        yield (json.dumps(half) + "\n").encode()
        if self.pull_gate is not None:
            await self.pull_gate.wait()
        self.blobs.add(digest)
        yield (json.dumps({**half, "completed": 1000}) + "\n").encode()
        if self.pull_error is not None:
            yield (json.dumps({"error": self.pull_error}) + "\n").encode()
            return
        self.models[model] = {"size": 1000, "num_ctx": None, "info": {}}
        yield b'{"status": "success"}\n'

    async def _handle(self, request: httpx.Request) -> httpx.Response:
        if not self.up:
            raise httpx.ConnectError("нет", request=request)
        path = request.url.path
        if path.startswith("/api/blobs/"):
            digest = path.rsplit("/", 1)[-1]
            if request.method == "HEAD":
                return httpx.Response(200 if digest in self.blobs else 404)
            await request.aread()
            assert request.headers["content-length"] == str(len(request.content))
            self.blobs.add(digest)
            return httpx.Response(201)
        body = json.loads(await request.aread() or b"{}")
        name = str(body.get("model", ""))
        key = name if ":" in name else f"{name}:latest"
        match path:
            case "/api/tags":
                items = [{"name": n, "size": m["size"]} for n, m in self.models.items()]
                return httpx.Response(200, json={"models": items})
            case "/api/ps":
                return httpx.Response(200, json={"models": [{"name": n} for n in self.loaded]})
            case "/api/pull":
                return httpx.Response(200, content=self._events(name))
            case "/api/create":
                self.created.append(body)
                base = body.get("from")
                source = self.models.get(
                    str(base) if ":" in str(base) else f"{base}:latest", {"size": 1000}
                )
                self.models[key] = {**source, "num_ctx": body["parameters"]["num_ctx"]}
                return httpx.Response(200, json={"status": "success"})
            case "/api/delete":
                del self.models[key]
                return httpx.Response(200)
            case "/api/show":
                info = {**QWEN_INFO, "general.parameter_count": 8_000_000_000}
                shown: JsonObject = {"model_info": info, "capabilities": ["vision"]}
                if name in self.thinking:
                    shown["thinking"] = self.thinking[name]
                return httpx.Response(200, json=shown)
            case "/api/generate":
                if body.get("keep_alive") == 0:
                    self.loaded.remove(name)
                    return httpx.Response(200, json={"done": True})
                if self.load_error is not None:
                    return httpx.Response(500, json={"error": self.load_error})
                self.loaded = [name]
                return httpx.Response(200, json={"eval_count": 60, "eval_duration": 1_000_000_000})
        return httpx.Response(404)


# устройство Qwen3-8B: 36 слоёв, 8 голов × (128 + 128) × 2 байта = 147 456 байт на токен
QWEN_INFO: JsonObject = {
    "general.architecture": "qwen3",
    "qwen3.block_count": 36,
    "qwen3.context_length": 40960,
    "qwen3.embedding_length": 4096,
    "qwen3.attention.head_count": 32,
    "qwen3.attention.head_count_kv": 8,
    "qwen3.attention.key_length": 128,
    "qwen3.attention.value_length": 128,
}


def gguf_bytes(meta: JsonObject) -> bytes:
    """Начало GGUF-файла с метаданными: int → u32, list → массив (u32 или bool), str."""

    def string(value: str) -> bytes:
        raw = value.encode()
        return struct.pack("<Q", len(raw)) + raw

    body = b"GGUF" + struct.pack("<IQQ", 3, 1, len(meta))
    for key, value in meta.items():
        body += string(key)
        if isinstance(value, str):
            body += struct.pack("<I", 8) + string(value)
        elif isinstance(value, list):
            kind, fmt = (7, "?") if isinstance(value[0], bool) else (4, "I")
            body += struct.pack("<IIQ", 9, kind, len(value))
            body += b"".join(struct.pack("<" + fmt, v) for v in value)
        else:
            body += struct.pack("<II", 4, value)
    return body


class FakeHub:
    """Hugging Face и реестр Ollama поверх `httpx.MockTransport` (этап 12)."""

    def __init__(self) -> None:
        self.requests: list[httpx.URL] = []
        self.up = True
        self.files: list[tuple[str, int]] = [
            ("Qwen3-8B-Q4_K_M.gguf", 5_000_000_000),
            ("Qwen3-8B-UD-Q2_K_XL.gguf", 3_000_000_000),
            ("Qwen3-8B-Q8_0-00001-of-00002.gguf", 9000),
            ("MTP/mtp-Qwen3-8B-Q4_0.gguf", 100),
            # черновые модели рядом с весами: по имени и по размеру
            ("dflash-Qwen3-8B-Q5_K_M.gguf", 2_000_000_000),
            ("speed-Qwen3-8B-Q8_0.gguf", 700_000_000),
            ("mmproj-BF16.gguf", 400),
            ("mmproj-F16.gguf", 300),
            ("README.md", 1),
        ]
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        if not self.up:
            raise httpx.ConnectError("нет сети", request=request)
        url = request.url
        self.requests.append(url)
        path = url.path
        if path == "/api/models":
            author = url.params.get("author", "someone")
            gguf = {"architecture": "qwen3", "context_length": 40960, "total": 8_000_000_000}
            item = {"downloads": len(author), "likes": 1, "gated": False, "gguf": gguf}
            return httpx.Response(
                200,
                json=[
                    {**item, "id": f"{author}/Qwen3-8B-GGUF", "pipeline_tag": "text-generation"},
                    {**item, "id": f"{author}/Pic-GGUF", "pipeline_tag": "text-to-image"},
                    {**item, "id": f"{author}/bge-embed-GGUF"},
                ],
            )
        if path == "/api/models/unsloth/Qwen3-8B-GGUF/tree/main":
            return httpx.Response(200, json=[{"path": p, "size": s} for p, s in self.files])
        if path == "/api/models/unsloth/Qwen3-8B-GGUF":
            return httpx.Response(200, json={"gguf": {"total": 8_000_000_000}})
        if path.startswith("/unsloth/Qwen3-8B-GGUF/resolve/main/") or path.endswith("sha256:lib"):
            return httpx.Response(206, content=gguf_bytes(QWEN_INFO))
        kind = "application/vnd.ollama.image."
        if path == "/v2/unsloth/Qwen3-8B-GGUF/manifests/Q4_K_M":
            layers = [
                {"mediaType": kind + "model", "digest": "sha256:" + "a" * 64, "size": 1000},
                {"mediaType": kind + "template", "digest": "sha256:t", "size": 5},
                {"mediaType": kind + "projector", "digest": "sha256:" + "b" * 64, "size": 300},
                {"mediaType": kind + "params", "digest": "sha256:p", "size": 20},
            ]
            return httpx.Response(200, json={"layers": layers})
        if path.endswith("/blobs/sha256:p"):
            return httpx.Response(200, json={"stop": ["<|im_end|>"]})
        if path.endswith("/blobs/sha256:" + "b" * 64):
            return httpx.Response(200, content=b"x" * 300)
        if path == "/v2/library/qwen3/manifests/8b":
            layers = [{"mediaType": kind + "model", "digest": "sha256:lib", "size": 5200}]
            return httpx.Response(200, json={"layers": layers})
        if path == "/v2/library/cloudy/manifests/latest":
            return httpx.Response(200, json={"layers": []})
        return httpx.Response(404)


class InMemoryCloudModelStore:
    """`CloudModelStore` в памяти (этап 13)."""

    def __init__(self) -> None:
        self.models: dict[str, CloudModel] = {}

    async def list(self) -> list[CloudModel]:
        return list(self.models.values())

    async def add(self, model: CloudModel) -> None:
        self.models[model.name] = model

    async def set_reasoning(
        self,
        name: str,
        efforts: tuple[ReasoningEffort, ...] | None,
        default_effort: ReasoningEffort | None,
    ) -> None:
        self.models[name] = replace(
            self.models[name], efforts=efforts, default_effort=default_effort
        )

    async def delete(self, name: str) -> None:
        self.models.pop(name, None)


CLOUD_KEY = "sk-or-v1-secret-7777"


def cloud_offer(model_id: str, price: str, **extra: object) -> JsonObject:
    return {
        "id": model_id,
        "name": f"Имя {model_id}",
        "context_length": 200_000,
        "pricing": {"prompt": price, "completion": price},
        "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]},
        "supported_parameters": ["tools"],
    } | extra


class FakeOpenRouter:
    """OpenRouter с расходом по ключу; `client` ходит в него с ключом, который задал шлюз."""

    def __init__(self) -> None:
        self.usage = 1.5
        self.usage_requests = 0
        self.catalog_requests = 0
        self.cost: float | None = 0.25
        self.requests: list[JsonObject] = []
        self.auth: list[str | None] = []
        self.failure: httpx.Response | None = None
        # None — каталог не отвечает
        self.offers: list[JsonObject] | None = [
            cloud_offer(
                "anthropic/claude",
                "0.000003",
                supported_parameters=["tools", "reasoning", "reasoning_effort"],
                reasoning={
                    "mandatory": True,
                    "supported_efforts": ["max", "xhigh", "high", "medium", "low"],
                    "default_effort": "medium",
                },
            ),
            cloud_offer("z-ai/glm:free", "0"),
            cloud_offer("anthropic/claude:batch", "0.0000015"),
            cloud_offer("~z-ai/latest", "0"),
            cloud_offer("openrouter/auto", "-1"),
            cloud_offer("painter", "0.1", architecture={"output_modalities": ["image"]}),
        ]
        self.key: Callable[[], str | None] = lambda: None
        self.client = OpenRouterClient(
            lambda: self.key(), transport=httpx.MockTransport(self._handle)
        )

    def _handle(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "openrouter.ai"
        auth = request.headers.get("authorization")
        if request.url.path.endswith("/models"):
            assert auth is None  # каталог публичный: ключ не отправляем
            self.catalog_requests += 1
            if self.offers is None:
                raise httpx.ConnectError("нет сети")
            return httpx.Response(200, json={"data": self.offers})
        if auth != f"Bearer {CLOUD_KEY}":
            return httpx.Response(401, json={"error": {"code": 401, "message": "User not found."}})
        if request.url.path.endswith("/key"):
            self.usage_requests += 1
            return httpx.Response(200, json={"data": {"usage_monthly": self.usage}})
        body = json.loads(request.content)
        self.requests.append(body)
        if self.failure is not None:
            return self.failure
        usage = {"prompt_tokens": 3, "completion_tokens": 2, "cost": self.cost}
        if not body["stream"]:
            message = {"role": "assistant", "content": "ок", "reasoning": "думаю"}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return httpx.Response(
                200, json={"id": "gen-1", "model": "x", "choices": [choice], "usage": usage}
            )
        delta = {"index": 0, "delta": {"content": "ок"}, "finish_reason": None}
        events: list[JsonObject] = [{"id": "gen-1", "model": "x", "choices": [delta]}]
        if self.cost is not None:
            events.append({"id": "gen-1", "model": "x", "choices": [], "usage": usage})
        text = ": OPENROUTER PROCESSING\n\n" + "".join(f"data: {json.dumps(e)}\n\n" for e in events)
        return httpx.Response(200, text=text + "data: [DONE]\n\n")


class InMemoryGatewayStore:
    """`GatewayStore` в памяти (этап 14)."""

    def __init__(self) -> None:
        self._gateways: dict[uuid.UUID, Gateway] = {}
        self._models: dict[str, GatewayModel] = {}

    async def gateways(self) -> list[Gateway]:
        return list(self._gateways.values())

    async def models(self) -> list[GatewayModel]:
        return list(self._models.values())

    async def add(self, gateway: Gateway) -> None:
        self._gateways[gateway.id] = gateway

    async def update(self, gateway: Gateway) -> None:
        self._gateways[gateway.id] = gateway

    async def delete(self, gateway_id: uuid.UUID) -> None:
        self._gateways.pop(gateway_id, None)
        self._models = {n: m for n, m in self._models.items() if m.gateway_id != gateway_id}

    async def add_model(self, model: GatewayModel) -> None:
        self._models[model.name] = model

    async def delete_model(self, name: str) -> None:
        self._models.pop(name, None)


CUSTOM_KEY = "gw-secret-key-a1b2"
CUSTOM_URL = "https://custom.example/v1"


class FakeCustomGateway:
    """Сторонний шлюз; `other.example` пускает без ключа, `down.example` не отвечает."""

    def __init__(self) -> None:
        self.models: list[JsonObject] | None = [
            {"id": "gpt", "context_length": 128_000},
            {"id": "claude"},
        ]
        self.requests: list[JsonObject] = []
        self.auth: list[str | None] = []
        self.failure: httpx.Response | None = None
        self.transport = httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        host, path = request.url.host, request.url.path
        if host == "down.example":
            raise httpx.ConnectError("нет")
        auth = request.headers.get("authorization")
        self.auth.append(auth)
        if host != "other.example" and auth != f"Bearer {CUSTOM_KEY}":
            return httpx.Response(401, json={"error": {"message": "Invalid key"}})
        if path == "/v1/models" and self.models is not None:
            return httpx.Response(200, json={"data": self.models})
        if path != "/v1/chat/completions":
            return httpx.Response(404, text="<html>Not Found</html>")
        body = json.loads(request.content)
        self.requests.append(body)
        if self.failure is not None:
            return self.failure
        if not body["stream"]:
            message = {"role": "assistant", "content": "ок", "reasoning": "думаю"}
            choice = {"index": 0, "message": message, "finish_reason": "stop"}
            return httpx.Response(200, json={"id": "1", "model": "другая", "choices": [choice]})
        delta = {"index": 0, "delta": {"content": "ок"}, "finish_reason": None}
        event = json.dumps({"id": "1", "model": "другая", "choices": [delta]})
        return httpx.Response(200, text=f"data: {event}\n\ndata: [DONE]\n\n")


@dataclass
class IndexedSource:
    """Запись `InMemorySearchStore`: источник, фрагменты и их векторы."""

    source: StaleSource
    model: str | None
    error: str | None
    at: datetime
    chunks: list[Chunk]
    vectors: list[list[float]] | None
    number: int = 0


class InMemorySearchStore:
    """`SearchStore` в памяти поверх фейков записей, документов и диалогов."""

    def __init__(
        self,
        records: InMemoryTranscriptionStore,
        documents: InMemoryDocumentStore,
        conversations: InMemoryConversationStore,
    ) -> None:
        self._records = records
        self._documents = documents
        self._conversations = conversations
        self._sources: dict[uuid.UUID, IndexedSource] = {}
        self._numbers = 0
        self.available = True
        # страницы базы знаний (этап 18): ссылку ставит `InMemoryKnowledgeStore`
        self.knowledge: InMemoryKnowledgeStore | None = None

    def _check(self) -> None:
        if not self.available:
            raise database_unavailable()

    def _every(self) -> list[tuple[SourceKind, uuid.UUID, str, str, datetime]]:
        records = self._records
        found: list[tuple[SourceKind, uuid.UUID, str, str, datetime]] = []
        for tid, r in records.records.items():
            if r.status == "done" and tid in records.results:
                state = repr((r.title, records.revisions.get(tid, 0), records.speakers.get(tid)))
                found.append(("transcription", tid, r.title, state, r.finished_at or r.created_at))
        for did, d in self._documents.documents.items():
            state = repr((d.meta.title, d.meta.format, d.meta.revision))
            found.append(("document", did, d.meta.title, state, d.meta.updated_at))
        for cid, c in self._conversations.conversations.items():
            if c.meta.context is None:
                state = repr((c.meta.title, c.meta.revision))
                found.append(("conversation", cid, c.meta.title, state, c.meta.updated_at))
        for pid, page in {} if self.knowledge is None else self.knowledge._pages.items():
            state = repr((page.title, page.revision))
            found.append(("knowledge", pid, page.title, state, page.updated_at))
        return found

    @property
    def sources(self) -> dict[uuid.UUID, IndexedSource]:
        """Индекс без удалённых источников (в БД их убирает каскад)."""
        alive = {sid for _, sid, *_ in self._every()}
        self._sources = {sid: s for sid, s in self._sources.items() if sid in alive}
        return self._sources

    async def stale(
        self, *, model: str | None, quiet_before: datetime, retry_before: datetime, limit: int
    ) -> list[StaleSource]:
        self._check()
        found: list[tuple[bool, datetime, StaleSource]] = []
        for kind, sid, title, state, at in self._every():
            row = self.sources.get(sid)
            known = row is not None and row.source.fingerprint == state
            fresh = (
                row is not None
                and known
                and (model is None or row.model == model)
                and not (row.error is not None and row.at < retry_before)
            )
            if not fresh and (kind in ("transcription", "knowledge") or at <= quiet_before):
                source = StaleSource(kind, sid, title, state, known)
                found.append((kind == "transcription", at, source))
        found.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return [source for *_, source in found[:limit]]

    async def replace(
        self,
        source: StaleSource,
        *,
        model: str | None,
        chunks: Sequence[Chunk],
        vectors: Sequence[Sequence[float]] | None,
        at: datetime,
        error: str | None = None,
    ) -> bool:
        self._check()
        if source.id not in {sid for _, sid, *_ in self._every()}:
            return False
        packed = None if vectors is None else [list(v) for v in vectors]
        # номер источника в БД при повторной индексации сохраняется
        old = self._sources.get(source.id)
        self._numbers += 1
        self._sources[source.id] = IndexedSource(
            source, model, error, at, list(chunks), packed, old.number if old else self._numbers
        )
        return True

    async def words(
        self,
        query: str,
        kinds: Collection[SourceKind] | None,
        limit: int,
        sources: Collection[int] | None = None,
    ) -> list[ChunkKey]:
        """Совпадение начала слова — вместо русской морфологии PostgreSQL."""
        self._check()
        stems = {w[:4] for w in re.findall(r"\w{4,}", query.lower())}
        found: list[tuple[int, ChunkKey]] = []
        for s in self.sources.values():
            if kinds is not None and s.source.kind not in kinds:
                continue
            if sources is not None and s.number not in sources:
                continue
            for position, chunk in enumerate(s.chunks):
                text = f"{chunk.caption} {chunk.text}".lower()
                hits = len(stems & {w[:4] for w in re.findall(r"\w{4,}", text)})
                if hits:
                    found.append((-hits, (s.number, position)))
        return [key for _, key in sorted(found)[:limit]]

    async def vector_sources(self, model: str) -> list[VectorSource]:
        self._check()
        return [
            VectorSource(s.number, s.source.kind, s.at)
            for s in self.sources.values()
            if s.model == model and s.error is None
        ]

    async def vectors(self, source_ids: Sequence[int]) -> list[VectorRow]:
        self._check()
        return [
            VectorRow(s.number, position, pack(vector))
            for s in self.sources.values()
            if s.number in source_ids
            for position, vector in enumerate(s.vectors or [])
        ]

    async def chunks(self, keys: Sequence[ChunkKey]) -> dict[ChunkKey, FoundChunk]:
        self._check()
        titles = {sid: title for _, sid, title, *_ in self._every()}
        found: dict[ChunkKey, FoundChunk] = {}
        for sid, s in self.sources.items():
            for position, chunk in enumerate(s.chunks):
                if (s.number, position) in keys:
                    found[s.number, position] = FoundChunk(
                        s.source.kind, sid, titles[sid], self._created_at(sid), chunk
                    )
        return found

    def _created_at(self, sid: uuid.UUID) -> datetime:
        if sid in self._records.records:
            return self._records.records[sid].created_at
        if sid in self._documents.documents:
            return self._documents.documents[sid].meta.created_at
        if self.knowledge is not None and sid in self.knowledge._pages:
            return self.knowledge._pages[sid].created_at
        return self._conversations.conversations[sid].meta.created_at

    async def is_current(self, kind: SourceKind, sid: uuid.UUID) -> bool:
        states = {(k, i): state for k, i, _, state, _ in self._every()}
        row = self.sources.get(sid)
        return row is not None and (row.error, row.source.fingerprint) == (
            None,
            states.get((kind, sid)),
        )

    async def status(self, model: str | None) -> IndexStatus:
        self._check()
        every, rows = self._every(), self.sources
        ready = [
            sid
            for _, sid, _, state, _ in every
            if sid in rows
            and rows[sid].source.fingerprint == state
            and rows[sid].error is None
            and (model is None or rows[sid].model == model)
        ]
        failed = [
            FailedSource(kind, sid, title, rows[sid].error or "")
            for kind, sid, title, *_ in every
            if sid in rows and rows[sid].error is not None
        ]
        chunks = sum(len(s.chunks) for s in rows.values())
        return IndexStatus(len(every), len(ready), chunks, failed)


def empty_search_store() -> InMemorySearchStore:
    """Пустой индекс для приложений, которым поиск не нужен."""
    return InMemorySearchStore(
        InMemoryTranscriptionStore(), InMemoryDocumentStore(), InMemoryConversationStore()
    )


class InMemoryAgentAccessStore:
    """`AgentAccessStore` в памяти поверх `InMemorySearchStore` (этап 15)."""

    def __init__(self, search: InMemorySearchStore) -> None:
        self._search = search
        self._open: set[tuple[MaterialKind, uuid.UUID]] = set()

    async def materials(self) -> list[Material]:
        self._search._check()
        found = [
            Material(kind, sid, title, self._search._created_at(sid), (kind, sid) in self._open)
            for kind, sid, title, *_ in self._search._every()
            if kind != "knowledge"
        ]
        return sorted(found, key=lambda m: (m.created_at, m.id), reverse=True)

    async def find(self, kind: MaterialKind, sid: uuid.UUID) -> Material | None:
        every = await self.materials()
        return next((m for m in every if (m.kind, m.id) == (kind, sid) and m.allowed), None)

    async def set_allowed(
        self, items: Collection[tuple[MaterialKind, uuid.UUID]], allowed: bool
    ) -> int:
        known = {(m.kind, m.id) for m in await self.materials()} & set(items)
        self._open = self._open | known if allowed else self._open - known
        return len(known)

    async def sources(self) -> set[int]:
        opened = {m.id for m in await self.materials() if m.allowed}
        return {s.number for sid, s in self._search.sources.items() if sid in opened}


def empty_agent_store() -> InMemoryAgentAccessStore:
    return InMemoryAgentAccessStore(empty_search_store())


class InMemoryProjectStore:
    """`ProjectStore` в памяти поверх фейков записей, документов и диалогов (этап 16)."""

    def __init__(self, search: InMemorySearchStore) -> None:
        self._search = search
        self._projects: dict[uuid.UUID, Project] = {}
        self._owner: dict[ItemRef, uuid.UUID] = {}

    def _view(self, project: Project) -> Project:
        alive = {(m.kind, m.id) for m in self._every()}
        items = [i for i, pid in self._owner.items() if pid == project.id and i in alive]
        return replace(project, items=items)

    def _every(self) -> list[ProjectMaterial]:
        self._search._check()
        search, found = self._search, []

        def add(kind: MaterialKind, sid: uuid.UUID, title: str, at: datetime, answer: bool) -> None:
            owner = self._owner.get((kind, sid))
            found.append(ProjectMaterial(kind, sid, title, at, answer, owner))

        for tid, r in search._records.records.items():
            add("transcription", tid, r.title, r.created_at, False)
        for did, d in search._documents.documents.items():
            add("document", did, d.meta.title, d.meta.created_at, False)
        for cid, c in search._conversations.conversations.items():
            if c.meta.document_id is None and c.meta.transcription_id is None:
                add(
                    "conversation", cid, c.meta.title, c.meta.created_at, c.meta.sources is not None
                )
        return sorted(found, key=lambda m: (m.created_at, m.id), reverse=True)

    async def all_projects(self) -> list[Project]:
        return by_name([self._view(p) for p in self._projects.values()])

    async def create(self, fields: ProjectFields) -> Project:
        self._search._check()
        project = Project(uuid.uuid4(), fields, datetime.now(UTC))
        self._projects[project.id] = project
        return project

    async def update(self, pid: uuid.UUID, changes: ProjectChanges) -> Project | None:
        project = self._projects.get(pid)
        if project is None:
            return None
        self._projects[pid] = replace(project, fields=replace(project.fields, **changes))
        return self._view(self._projects[pid])

    async def delete(self, pid: uuid.UUID) -> bool:
        self._owner = {item: owner for item, owner in self._owner.items() if owner != pid}
        return self._projects.pop(pid, None) is not None

    async def materials(self) -> list[ProjectMaterial]:
        return self._every()

    async def move(self, items: Collection[ItemRef], project: uuid.UUID | None) -> int | None:
        if project is not None and project not in self._projects:
            return None
        known = {(m.kind, m.id) for m in self._every()} & set(items)
        for item in known:
            self._owner.pop(item, None)
            if project is not None:
                self._owner[item] = project
        return len(known)

    async def sources(self, pid: uuid.UUID) -> set[int] | None:
        if pid not in self._projects:
            return None
        own = {sid for (_, sid), owner in self._owner.items() if owner == pid}
        if self._search.knowledge is not None:
            own |= {p.id for p in self._search.knowledge._pages.values() if p.project == pid}
        return {s.number for sid, s in self._search.sources.items() if sid in own}


class InMemoryActionStore:
    """`ActionStore` в памяти поверх фейков записей и проектов (этап 17)."""

    def __init__(self, records: InMemoryTranscriptionStore, projects: InMemoryProjectStore) -> None:
        self._records, self._projects = records, projects
        self._items: dict[uuid.UUID, tuple[Scope, ActionItem]] = {}
        self._scans: dict[uuid.UUID, datetime] = {}
        records.before_delete = self._leave
        records.after_rename = self._rename

    def _rename(self, tid: uuid.UUID, names: dict[str, str]) -> None:
        for aid, (scope, item) in self._items.items():
            if scope.id == tid:
                self._items[aid] = scope, replace(item, owner=names.get(item.owner, item.owner))

    def _leave(self, tid: uuid.UUID) -> None:
        project = self._projects._owner.get(("transcription", tid))
        for aid, (scope, item) in list(self._items.items()):
            if scope.id != tid:
                continue
            if project is None or item.status not in CONFIRMED:
                del self._items[aid]
                continue
            title = self._records.records[tid].title
            left = replace(item, transcription=None, start=None, source=title)
            self._items[aid] = Scope("project", project), left

    def _exists(self, scope: Scope) -> bool:
        self._records._check()
        owners = self._projects._projects if scope.kind == "project" else self._records.records
        return scope.id in owners

    async def board(self, scope: Scope) -> ActionBoard | None:
        if not self._exists(scope):
            return None
        inside = {scope.id}
        if scope.kind == "project":
            inside |= {sid for (_, sid), pid in self._projects._owner.items() if pid == scope.id}
        return ActionBoard(
            [item for owner, item in self._items.values() if owner.id in inside],
            [
                ScannedRecord(tid, record.title, self._scans.get(tid))
                for tid, record in self._records.records.items()
                if tid in inside and record.status == "done"
            ],
        )

    async def create(self, scope: Scope, action: NewAction) -> ActionItem | None:
        if not self._exists(scope):
            return None
        item = ActionItem(
            id=uuid.uuid4(),
            kind=action.kind,
            status="open",
            text=action.text,
            owner=action.owner,
            due=action.due,
            due_date=action.due_date,
            start=None,
            original="",
            source="",
            transcription=scope.id if scope.kind == "transcription" else None,
        )
        self._items[item.id] = scope, item
        return item

    async def update(self, aid: uuid.UUID, changes: ActionChanges) -> ActionItem | None:
        if aid not in self._items:
            return None
        scope, item = self._items[aid]
        item = replace(item, **changes)
        item = replace(item, status=settled(item.kind, item.status))
        self._items[aid] = scope, item
        return item

    async def set_status(self, ids: Collection[uuid.UUID], status: ActionStatus) -> int:
        return len([aid for aid in ids if await self.update(aid, {"status": status})])

    async def delete(self, aid: uuid.UUID) -> bool:
        return self._items.pop(aid, None) is not None

    async def save_scan(self, tid: uuid.UUID, found: Sequence[FoundAction]) -> int | None:
        scope = Scope("transcription", tid)
        if not self._exists(scope):
            return None
        known = {item.original for owner, item in self._items.values() if owner.id == tid}
        fresh = {action.text: action for action in found if action.text not in known}
        for action in fresh.values():
            item = await self.create(scope, NewAction(action.kind, action.text, action.owner))
            assert item is not None
            self._items[item.id] = (
                scope,
                replace(
                    item,
                    status="proposed",
                    due=action.due,
                    start=action.start,
                    original=action.text,
                ),
            )
        self._scans[tid] = datetime.now(UTC)
        return len(fresh)


class InMemoryKnowledgeStore:
    """`KnowledgeStore` в памяти поверх фейка проектов (этап 18)."""

    def __init__(self, projects: InMemoryProjectStore) -> None:
        self._projects = projects
        self._pages: dict[uuid.UUID, KnowledgePage] = {}
        self._versions: dict[uuid.UUID, list[Version]] = {}
        self._waiting: dict[uuid.UUID, Proposal] = {}
        projects._search.knowledge = self
        projects._search._conversations.knowledge = self

    def _check(self) -> None:
        self._projects._search._check()

    def _view(self, page: KnowledgePage) -> KnowledgePage:
        return page if page.project in self._projects._projects else replace(page, project=None)

    async def pages(self) -> list[KnowledgePage]:
        self._check()
        return by_title([self._view(page) for page in self._pages.values()])

    async def page(self, pid: uuid.UUID) -> KnowledgePage | None:
        self._check()
        page = self._pages.get(pid)
        return None if page is None else self._view(page)

    async def versions(self, pid: uuid.UUID) -> list[Version]:
        return self._versions.get(pid, [])[::-1]

    def _write(
        self, page: KnowledgePage, title: str, sections: Sections, author: str, reason: str
    ) -> KnowledgePage:
        sections = {name: sections[name] for name in SECTIONS if name in sections}
        if page.revision and (page.title, page.sections) == (title, sections):
            return self._view(page)
        now = datetime.now(UTC)
        page = replace(
            page, title=title, sections=sections, revision=page.revision + 1, updated_at=now
        )
        self._pages[page.id] = page
        version = Version(page.revision, title, sections, author, reason, now)
        self._versions.setdefault(page.id, []).append(version)
        return self._view(page)

    async def save(
        self, pid: uuid.UUID, revision: int, title: str, sections: Sections, reason: str = ""
    ) -> KnowledgePage | None:
        page = self._pages.get(pid)
        if page is None:
            return None
        if page.revision != revision:
            raise knowledge_conflict()
        return self._write(page, title, sections, "", reason)

    async def set_project(self, pid: uuid.UUID, project: uuid.UUID | None) -> KnowledgePage | None:
        if pid not in self._pages:
            return None
        self._check_project(project)
        self._pages[pid] = replace(self._pages[pid], project=project)
        return self._pages[pid]

    def _check_project(self, project: uuid.UUID | None) -> None:
        if project is not None and project not in self._projects._projects:
            raise project_not_found()

    async def delete(self, pid: uuid.UUID) -> bool:
        self._versions.pop(pid, None)
        self._waiting = {k: p for k, p in self._waiting.items() if p.content.page != pid}
        return self._pages.pop(pid, None) is not None

    async def proposals(self) -> list[Proposal]:
        self._check()
        return list(self._waiting.values())

    async def proposal(self, pid: uuid.UUID) -> Proposal | None:
        return self._waiting.get(pid)

    async def propose(self, new: NewProposal) -> Proposal:
        self._check()
        if new.page is not None and new.page not in self._pages:
            raise knowledge_not_found()
        for waiting in self._waiting.values():
            if waiting.content.same(new):
                return waiting
        if len(self._waiting) >= MAX_PENDING:
            raise knowledge_queue_full(MAX_PENDING)
        proposal = Proposal(uuid.uuid4(), new, datetime.now(UTC))
        self._waiting[proposal.id] = proposal
        return proposal

    async def accept(
        self,
        pid: uuid.UUID,
        revision: int | None,
        title: str,
        sections: Sections,
        project: uuid.UUID | None,
    ) -> KnowledgePage | None:
        proposal = self._waiting.get(pid)
        if proposal is None:
            return None
        new, now = proposal.content, datetime.now(UTC)
        if new.page is None:
            self._check_project(project)
            page = KnowledgePage(uuid.uuid4(), "", {}, 0, project, now, now)
        else:
            page = self._pages[new.page]
        if (None if new.page is None else page.revision) != revision:
            raise knowledge_conflict()
        del self._waiting[pid]
        return self._write(page, title, sections, new.author, new.reason)

    async def reject(self, pid: uuid.UUID) -> bool:
        return self._waiting.pop(pid, None) is not None


def web_hit(
    url: str, title: str = "Страница", snippet: str = "описание", **extra: str
) -> JsonObject:
    """Результат SearXNG; `date` — дата публикации."""
    return {
        "url": url,
        "title": title,
        "content": snippet,
        "publishedDate": extra.get("date"),
    }


class FakeInternet:
    """SearXNG и сайты: `results` — выдача по запросу, сайт без `page` отвечает 403.

    `broken` — запросы, на которые SearXNG отвечает 500; `hanging` — сайты, которые не отвечают.
    """

    def __init__(self) -> None:
        self.results: dict[str, list[JsonObject]] = {}
        self.failed: list[list[str]] = []
        self.asked: list[str] = []
        self.opened: list[str] = []
        self.broken: set[str] = set()
        self.hanging: set[str] = set()
        self._pages: dict[str, str] = {}

    def page(self, host: str, text: str) -> None:
        self._pages[host] = f"<html><body><article><p>{text}</p></article></body></html>"

    def _searx(self, request: httpx.Request) -> httpx.Response:
        query = request.url.params["q"]
        assert request.url.params["format"] == "json"
        self.asked.append(query)
        if query in self.broken:
            return httpx.Response(500)
        return httpx.Response(
            200,
            json={"results": self.results.get(query, []), "unresponsive_engines": self.failed},
        )

    async def _site(self, request: httpx.Request) -> httpx.Response:
        host = request.headers["host"]
        self.opened.append(host)
        if host in self.hanging:
            await asyncio.Event().wait()
        page = self._pages.get(host)
        if page is None:
            return httpx.Response(403)
        return httpx.Response(200, headers={"Content-Type": "text/html"}, text=page)

    def fetcher(self) -> PageFetcher:
        async def resolve(_host: str) -> list[str]:
            return ["93.184.216.34"]

        client = httpx.AsyncClient(transport=httpx.MockTransport(self._site))
        return PageFetcher(client, resolve)

    def search(self, read_seconds: float = READ_SECONDS) -> WebSearch:
        searx = SearxClient("http://searxng:8080", httpx.MockTransport(self._searx))
        return WebSearch(searx, self.fetcher(), read_seconds=read_seconds)


class InMemoryWebAccessStore:
    def __init__(self) -> None:
        self.allowed = False

    async def get(self) -> bool:
        return self.allowed

    async def set(self, allowed: bool) -> None:
        self.allowed = allowed
