"""POST /api/search и GET /api/search/status (этап 11)."""

import uuid
from typing import Any

import httpx
import pytest

from ai_gateway.conversations import AssistantMessage, ChatSettings, UserMessage
from ai_gateway.diarization import LabeledTurn, Speakers
from tests.conftest import GatewayClient
from tests.fakes import make_result, new_transcription

RELEASE = "# План\n\n## Сроки\n\nВыкатываемся в марте."
CAT = "Кошка просит корм."


async def index(client: GatewayClient) -> None:
    while await client.app.state.indexer.step():
        pass


async def search(client: GatewayClient, query: str, **extra: object) -> Any:
    response = await client.post("/api/search", json={"query": query} | extra)
    assert response.status_code == 200, response.text
    return response.json()


async def _record(client: GatewayClient) -> uuid.UUID:
    new = new_transcription()
    await client.store.create(new)
    await client.store.finish(new.id, make_result("запуск проекта в марте"), None, None)
    client.store.speakers[new.id] = Speakers("m", [LabeledTurn(0, 100, "S1")], {"S1": "Анна"})
    return new.id


async def test_finds_by_meaning(make_client):
    client = await make_client(embedding=True)
    plan = await client.documents.create("План", "a.md", "markdown", RELEASE)
    await client.documents.create("Дом", "b.md", "markdown", CAT)
    await index(client)
    # ни одного общего слова с документом
    body = await search(client, "какой срок у проекта")
    assert body["mode"] == "hybrid"
    [hit] = body["data"]
    assert hit.pop("score") > 0
    assert hit == {
        "kind": "document",
        "id": str(plan.meta.id),
        "title": "План",
        "caption": "План › План › Сроки",
        "created_at": plan.meta.created_at.isoformat(),
        "text": RELEASE,
        "start": None,
        "end": None,
        "speakers": [],
        "char_start": 0,
        "char_end": len(RELEASE),
        "message": None,
    }


async def test_record_hit_has_time_and_speakers(make_client):
    client = await make_client(embedding=True)
    tid = await _record(client)
    await index(client)
    [hit] = (await search(client, "какой срок у проекта"))["data"]
    assert (hit["kind"], hit["id"], hit["title"]) == ("transcription", str(tid), "Планёрка")
    assert hit["speakers"] == ["Анна"]
    assert hit["text"].startswith("Анна: ")
    assert hit["start"] is not None and hit["end"] > hit["start"]


async def test_dialog_hit_has_message(make_client):
    client = await make_client(embedding=True)
    await client.conversations.create(
        "Чат",
        ChatSettings("m", "", None, None, None),
        [
            UserMessage("привет", ()),
            AssistantMessage("Кошка любит корм", "", "done", None, None, "m"),
        ],
    )
    await index(client)
    [hit] = (await search(client, "чем занять животное сегодня"))["data"]
    assert (hit["kind"], hit["message"]) == ("conversation", 1)


async def test_question_off_topic_finds_nothing(make_client):
    """Совпало слово «просит», но по смыслу ничего близкого нет."""
    client = await make_client(embedding=True)
    await client.documents.create("Дом", "b.md", "markdown", CAT)
    await index(client)
    assert (await search(client, "кто просит бюджет и деньги"))["data"] == []


async def test_exact_term_is_found_without_meaning(make_client):
    client = await make_client(embedding=True)
    await client.documents.create("Дом", "b.md", "markdown", CAT + " Код AX-17.")
    await index(client)
    assert len((await search(client, "просит"))["data"]) == 1


async def test_kinds_filter(make_client):
    client = await make_client(embedding=True)
    await _record(client)
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    for kind in ("transcription", "document"):
        for query in ("какой срок у проекта", "марте"):
            data = (await search(client, query, kinds=[kind]))["data"]
            assert [h["kind"] for h in data] == [kind]
    assert (await search(client, "марте", kinds=["conversation"]))["data"] == []


async def test_limit_and_cap_per_source(make_client):
    client = await make_client(embedding=True)
    long = "\n\n".join(f"Срок {i}. " + "слово " * 150 for i in range(9))
    await client.documents.create("Длинный", "a.md", "markdown", long)
    await client.documents.create("План", "b.md", "markdown", RELEASE)
    await index(client)
    titles = [h["title"] for h in (await search(client, "какой срок у проекта"))["data"]]
    assert sorted(titles) == ["Длинный"] * 5 + ["План"]
    assert len((await search(client, "какой срок у проекта", limit=2))["data"]) == 2


async def test_new_text_is_found_without_restart(make_client):
    client = await make_client(embedding=True)
    doc = await client.documents.create("Док", "a.md", "markdown", CAT)
    await index(client)
    assert (await search(client, "какой срок у проекта"))["data"] == []
    await client.documents.write_text(doc.meta.id, revision=0, text=RELEASE)
    await index(client)
    assert len((await search(client, "какой срок у проекта"))["data"]) == 1
    await client.documents.delete(doc.meta.id)
    assert (await search(client, "какой срок у проекта"))["data"] == []


async def test_model_failure_falls_back_to_words(make_client):
    client = await make_client(embedding=True)
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    for failure in (httpx.ConnectError("нет"), httpx.Response(500, json={"error": "x"})):
        client.ollama.embed_error = failure
        body = await search(client, "что у нас выкатываемся в марте")
        assert (body["mode"], len(body["data"])) == ("words", 1)


async def test_without_model_words_only(make_client):
    client = await make_client()
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    body = await search(client, "что же там будет в марте")
    assert (body["mode"], len(body["data"])) == ("words", 1)
    assert client.ollama.embed_requests == []


async def test_vectors_are_not_ready_yet(make_client):
    """Модель появилась, а векторов ещё нет: «ничего не нашлось» было бы неправдой."""
    client = await make_client(embedding=True)
    client.ollama.embed_error = httpx.ConnectError("нет")
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    client.ollama.embed_error = None
    body = await search(client, "что же там будет в марте")
    assert (body["mode"], len(body["data"])) == ("words", 1)


async def test_other_vector_size_is_ignored(make_client):
    """Модель скачали заново в другой версии: размеры не сходятся — сравнивать нельзя."""
    client = await make_client(embedding=True)
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    client.ollama.embed_error = httpx.Response(200, json={"embeddings": [[1.0, 0.0]]})
    body = await search(client, "что же там будет в марте")
    assert (body["mode"], len(body["data"])) == ("words", 1)


@pytest.mark.parametrize("query", ["а что там было", "и", "???", "' & | !", "😀"])
async def test_strange_queries(make_client, query):
    client = await make_client(embedding=True)
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    assert (await search(client, query))["data"] == []


@pytest.mark.parametrize(
    ("body", "param"),
    [
        ({"query": ""}, "query"),
        ({"query": "   "}, "query"),
        ({"query": "а" * 1001}, "query"),
        ({"query": "а", "limit": 0}, "limit"),
        ({"query": "а", "limit": 51}, "limit"),
        ({"query": "а", "kinds": []}, "kinds"),
        ({"query": "а", "extra": 1}, "extra"),
        ({}, "query"),
    ],
)
async def test_bad_request(make_client, body, param):
    client = await make_client()
    r = await client.post("/api/search", json=body)
    assert (r.status_code, r.json()["error"]["param"]) == (400, param)


async def test_status(make_client):
    client = await make_client(embedding=True)
    plan = await client.documents.create("План", "a.md", "markdown", RELEASE)
    body = (await client.get("/api/search/status")).json()
    assert body == {
        "enabled": True,
        "available": True,
        "model": "embeddinggemma",
        "total": 1,
        "indexed": 0,
        "failed": [],
    }
    client.ollama.embed_error = httpx.Response(400, json={"error": "длинно"})
    await index(client)
    body = (await client.get("/api/search/status")).json()
    assert body["failed"] == [
        {"kind": "document", "id": str(plan.meta.id), "title": "План", "message": "длинно"}
    ]


async def test_status_shows_missing_model(make_client):
    client = await make_client(embedding=True)
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    client.ollama.embed_error = httpx.Response(404, json={"error": "not found"})
    await index(client)
    body = (await client.get("/api/search/status")).json()
    assert (body["enabled"], body["available"], body["indexed"]) == (True, False, 0)


async def test_status_without_model(make_client):
    client = await make_client()
    await client.documents.create("План", "a.md", "markdown", RELEASE)
    await index(client)
    body = (await client.get("/api/search/status")).json()
    assert (body["enabled"], body["available"], body["model"]) == (False, False, None)
    assert (body["total"], body["indexed"]) == (1, 1)


async def test_needs_api_key(make_client):
    client = await make_client(api_key="k")
    assert (await client.post("/api/search", json={"query": "а"})).status_code == 401


async def test_database_is_down(make_client):
    client = await make_client()
    client.search.available = False
    r = await client.post("/api/search", json={"query": "а"})
    assert (r.status_code, r.json()["error"]["code"]) == (503, "database_unavailable")


async def test_body_too_large_413(make_client):
    client = await make_client(max_upload_mb=1)
    r = await client.post("/api/search", json={"query": "а" * 2 * 1024 * 1024})
    assert (r.status_code, r.json()["error"]["code"]) == (413, "request_too_large")
