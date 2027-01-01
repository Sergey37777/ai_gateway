"""API диалогов чата `/api/conversations…` (фейковое хранилище)."""

import asyncio
import json
import uuid
from typing import Any  # JSON запросов и ответов в тестах

import pytest

from tests.conftest import GatewayClient, MakeClient

URL = "/api/conversations"
SETTINGS: dict[str, Any] = {
    "model": "qwen3-14b",
    "system_prompt": "",
    "temperature": None,
    "max_tokens": None,
    "reasoning_effort": None,
    "web_search": False,
}
IMAGE = {"name": "cat.png", "data_url": "data:image/png;base64,iVBORw0KGgo="}


def user(text: str = "Привет", images: list[dict[str, str]] | None = None) -> dict[str, Any]:
    return {"role": "user", "text": text, "images": images or []}


def assistant(text: str = "Здравствуйте", **extra: Any) -> dict[str, Any]:
    return {
        "role": "assistant",
        "text": text,
        "reasoning": "",
        "status": "done",
        "error": None,
        "usage": {"prompt_tokens": 5, "completion_tokens": 2},
        "model": "qwen3-14b",
        "web": None,
        **extra,
    }


async def create(client: GatewayClient, **body: Any) -> dict[str, Any]:
    payload = {"title": "Привет", "settings": SETTINGS, "messages": [user()], **body}
    r = await client.post(URL, json=payload)
    assert r.status_code == 201, r.text
    data: dict[str, Any] = r.json()
    return data


async def test_create_returns_201_and_get(make_client):
    client = await make_client()
    body = await create(client, title="  Привет  ", messages=[user(images=[IMAGE]), assistant()])
    assert body["title"] == "Привет"
    assert body["revision"] == 0
    assert body["message_count"] == 2
    assert body["settings"] == SETTINGS
    assert body["created_at"].endswith("Z")
    got = (await client.get(f"{URL}/{body['id']}")).json()
    assert got == body
    assert got["messages"] == [user(images=[IMAGE]), assistant()]


@pytest.mark.parametrize(
    ("change", "param"),
    [
        ({"title": "   "}, "title"),
        ({"title": "x" * 201}, "title"),
        ({"settings": {**SETTINGS, "temperature": 3}}, "temperature"),
        ({"settings": {**SETTINGS, "max_tokens": 0}}, "max_tokens"),
        ({"settings": {**SETTINGS, "reasoning_effort": "ultra"}}, "reasoning_effort"),
        ({"settings": {**SETTINGS, "model": ""}}, "model"),
        ({"messages": [user(images=[{"name": "a", "data_url": "http://x/a.png"}])]}, "data_url"),
        ({"messages": [{**user(), "status": "done"}]}, "status"),
        ({"messages": [{**user(), "extra": 1}]}, "extra"),
        ({"messages": [{"role": "system", "text": "x"}]}, "role"),
        ({"messages": [user("плохой\x00текст")]}, "text"),
        (
            {"messages": [user(images=[{"name": "a", "data_url": "data:image/png;base64,\x00"}])]},
            "data_url",
        ),
    ],
)
async def test_create_validation(
    make_client: MakeClient, change: dict[str, Any], param: str
) -> None:
    client = await make_client()
    payload = {"title": "Привет", "settings": SETTINGS, "messages": [user()], **change}
    r = await client.post(URL, json=payload)
    assert r.status_code == 400, r.text
    error = r.json()["error"]
    assert error["code"] == "invalid_request_error"
    assert error["param"] == param


async def test_assistant_error_requires_message(make_client):
    client = await make_client()
    r = await client.post(
        URL,
        json={
            "title": "x",
            "settings": SETTINGS,
            "messages": [user(), assistant(status="error", error=None)],
        },
    )
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "error"


async def test_list_and_search(make_client):
    client = await make_client()
    first = await create(client, title="Котики", messages=[user("Привет")])
    second = await create(client, title="Разное", messages=[user("Расскажи про котиков")])
    page = (await client.get(URL)).json()
    assert [i["id"] for i in page["data"]] == [second["id"], first["id"]]
    assert page["next"] is None
    item = page["data"][0]
    assert item == {
        "id": second["id"],
        "title": "Разное",
        "model": "qwen3-14b",
        "message_count": 1,
        "created_at": second["created_at"],
        "updated_at": second["updated_at"],
        "document_id": None,
        "transcription_id": None,
        "quote": None,
    }
    found = (await client.get(URL, params={"q": "котик"})).json()["data"]
    snippets = {i["id"]: i.get("snippet") for i in found}
    assert snippets == {first["id"]: None, second["id"]: "Расскажи про котиков"}
    limited = (await client.get(URL, params={"limit": 1})).json()
    assert limited["next"] is not None
    rest = (await client.get(URL, params={"limit": 1, "before": limited["next"]})).json()
    assert [i["id"] for i in rest["data"]] == [first["id"]]


async def test_list_bad_cursor(make_client):
    client = await make_client()
    r = await client.get(URL, params={"before": "!!"})
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "before"


async def test_patch_title_and_settings(make_client):
    client = await make_client()
    body = await create(client)
    other = {**SETTINGS, "system_prompt": "Кратко", "temperature": 0.5}
    r = await client.patch(f"{URL}/{body['id']}", json={"title": " Новое ", "settings": other})
    assert r.status_code == 200, r.text
    meta = r.json()
    assert (meta["title"], meta["settings"], meta["revision"]) == ("Новое", other, 0)
    assert meta["updated_at"] == body["updated_at"]
    assert "messages" not in meta
    empty = await client.patch(f"{URL}/{body['id']}", json={})
    assert empty.status_code == 400


async def test_put_tail(make_client):
    client = await make_client()
    body = await create(client)
    r = await client.put(
        f"{URL}/{body['id']}/messages",
        params={"from": 1},
        json={"revision": 0, "messages": [assistant(), user("Ещё")]},
    )
    assert r.status_code == 200, r.text
    result = r.json()
    assert result["revision"] == 1
    assert result["message_count"] == 3
    assert result["updated_at"] > body["updated_at"]
    got = (await client.get(f"{URL}/{body['id']}")).json()
    assert [m["text"] for m in got["messages"]] == ["Привет", "Здравствуйте", "Ещё"]


async def test_put_conflict(make_client):
    client = await make_client()
    body = await create(client)
    r = await client.put(
        f"{URL}/{body['id']}/messages", params={"from": 1}, json={"revision": 3, "messages": []}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conversation_conflict"


async def test_put_from_out_of_range(make_client):
    client = await make_client()
    body = await create(client)
    r = await client.put(
        f"{URL}/{body['id']}/messages", params={"from": 5}, json={"revision": 0, "messages": []}
    )
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "from"
    negative = await client.put(
        f"{URL}/{body['id']}/messages", params={"from": -1}, json={"revision": 0, "messages": []}
    )
    assert negative.status_code == 400


@pytest.mark.parametrize("cid", [str(uuid.uuid4()), "abc"])
async def test_not_found(make_client: MakeClient, cid: str) -> None:
    client = await make_client()
    tail = {"revision": 0, "messages": []}
    responses = [
        await client.get(f"{URL}/{cid}"),
        await client.patch(f"{URL}/{cid}", json={"title": "x"}),
        await client.put(f"{URL}/{cid}/messages", params={"from": 0}, json=tail),
        await client.delete(f"{URL}/{cid}"),
    ]
    for r in responses:
        assert r.status_code == 404, r.text
        assert r.json()["error"]["code"] == "conversation_not_found"


async def test_delete(make_client):
    client = await make_client()
    body = await create(client)
    assert (await client.delete(f"{URL}/{body['id']}")).status_code == 204
    assert (await client.get(f"{URL}/{body['id']}")).status_code == 404


async def test_body_limit(make_client):
    client = await make_client(max_upload_mb=1)
    big = {"name": "big.png", "data_url": "data:image/png;base64," + "A" * (3 * 1024 * 1024)}
    r = await client.post(
        URL, json={"title": "x", "settings": SETTINGS, "messages": [user(images=[big])]}
    )
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "request_too_large"
    body = await create(client)
    r = await client.put(
        f"{URL}/{body['id']}/messages",
        params={"from": 1},
        json={"revision": 0, "messages": [user(images=[big])]},
    )
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "request_too_large"


async def test_api_key_required(make_client):
    client = await make_client(api_key="secret")
    assert (await client.get(URL)).status_code == 401
    ok = await client.get(URL, headers={"Authorization": "Bearer secret"})
    assert ok.status_code == 200


async def test_chat_completions_not_saved(make_client):
    client = await make_client()
    client.ollama.queue_fixture("complete_basic")
    r = await client.post(
        "/v1/chat/completions",
        json={"model": "qwen3-14b", "messages": [{"role": "user", "content": "Привет"}]},
    )
    assert r.status_code == 200
    assert (await client.get(URL)).json()["data"] == []


# --- вопросы к документам (этап 6) -----------------------------------------------------


async def make_document(client: GatewayClient) -> str:
    document = await client.documents.create("Спека", "spec.md", "markdown", "# Спека\n\nтекст")
    return str(document.meta.id)


async def test_create_with_document(make_client):
    client = await make_client()
    did = await make_document(client)
    link = {"id": did, "quote": "  FOR UPDATE  ", "context": "# Спека"}
    body = await create(client, document=link)
    assert (body["document_id"], body["quote"], body["context"]) == (did, "FOR UPDATE", "# Спека")
    got = (await client.get(f"{URL}/{body['id']}")).json()
    assert got["document_id"] == did


async def test_plain_conversation_has_null_document(make_client):
    client = await make_client()
    body = await create(client)
    assert (body["document_id"], body["quote"], body["context"]) == (None, None, None)


async def test_create_with_missing_document_404(make_client):
    client = await make_client()
    link = {"id": str(uuid.uuid4()), "quote": "ц", "context": "к"}
    r = await client.post(
        URL, json={"title": "q", "settings": SETTINGS, "messages": [user()], "document": link}
    )
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "document_not_found"
    assert r.json()["error"]["param"] == "document.id"


@pytest.mark.parametrize("quote", ["   ", "ж" * 4001, "a\x00b"])
async def test_quote_bounds(make_client, quote):
    client = await make_client()
    did = await make_document(client)
    link = {"id": did, "quote": quote, "context": "к"}
    r = await client.post(
        URL, json={"title": "q", "settings": SETTINGS, "messages": [user()], "document": link}
    )
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "quote"


async def test_list_hides_document_questions_and_filters(make_client):
    client = await make_client()
    did = await make_document(client)
    chat = await create(client, title="Чат")
    asked = await create(client, title="Вопрос", document={"id": did, "quote": "ц", "context": "к"})
    plain = (await client.get(URL)).json()["data"]
    assert [i["id"] for i in plain] == [chat["id"]]
    assert plain[0]["document_id"] is None
    by_doc = (await client.get(URL, params={"document": did})).json()["data"]
    assert [i["id"] for i in by_doc] == [asked["id"]]
    assert (by_doc[0]["document_id"], by_doc[0]["quote"]) == (did, "ц")
    assert "context" not in by_doc[0]


async def test_list_bad_document_uuid_400(make_client):
    client = await make_client()
    r = await client.get(URL, params={"document": "не-uuid"})
    assert r.status_code == 400
    assert r.json()["error"]["param"] == "document"


# --- импорт (этап 6.3) -----------------------------------------------------------------

IMPORTED: dict[str, Any] = {
    "source": "chatgpt",
    "id": "conv-1",
    "created_at": "2024-03-01T10:00:00Z",
    "updated_at": "2024-03-02T12:30:00+03:00",
}


async def test_create_imported_keeps_dates(make_client):
    client = await make_client()
    body = await create(client, imported=IMPORTED)
    assert body["created_at"] == "2024-03-01T10:00:00Z"
    assert body["updated_at"] == "2024-03-02T09:30:00Z"
    got = (await client.get(f"{URL}/{body['id']}")).json()
    assert got["created_at"] == body["created_at"]


async def test_create_imported_twice_conflict(make_client):
    client = await make_client()
    await create(client, imported=IMPORTED)
    payload = {"title": "x", "settings": SETTINGS, "messages": [user()], "imported": IMPORTED}
    r = await client.post(URL, json=payload)
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "conversation_exists"
    # тот же id из другого источника — другой диалог
    await create(client, imported={**IMPORTED, "source": "claude"})


async def test_create_imported_with_document_rejected(make_client):
    client = await make_client()
    did = await make_document(client)
    payload = {
        "title": "x",
        "settings": SETTINGS,
        "messages": [user()],
        "imported": IMPORTED,
        "document": {"id": did, "quote": "q", "context": "c"},
    }
    r = await client.post(URL, json=payload)
    assert r.status_code == 400, r.text
    assert r.json()["error"]["param"] == "imported"


@pytest.mark.parametrize(
    "change",
    [
        {"created_at": "2024-03-01T10:00:00"},
        {"source": "Chat GPT"},
        {"source": ""},
        {"id": ""},
        {"id": "x" * 201},
        {"id": "a\x00b"},
    ],
)
async def test_create_imported_validation(make_client, change):
    client = await make_client()
    payload = {
        "title": "x",
        "settings": SETTINGS,
        "messages": [user()],
        "imported": {**IMPORTED, **change},
    }
    r = await client.post(URL, json=payload)
    assert r.status_code == 400, r.text


async def test_create_imported_updated_before_created(make_client):
    client = await make_client()
    body = await create(client, imported={**IMPORTED, "updated_at": "2024-01-01T00:00:00Z"})
    assert body["updated_at"] == body["created_at"] == "2024-03-01T10:00:00Z"


# --- вопросы к записям (этап 9) --------------------------------------------------------


async def make_record(client: GatewayClient) -> str:
    r = await client.post("/api/transcriptions", files={"file": ("a.wav", b"RIFF", "audio/wav")})
    assert r.status_code == 202, r.text
    return str(r.json()["id"])


async def test_record_question_create_list_and_cascade(make_client):
    client = await make_client()
    tid = await make_record(client)
    chat = await create(client)
    asked = await create(
        client, title="Конспект", transcription={"id": tid, "context": " [00:00] Привет "}
    )
    assert (asked["transcription_id"], asked["context"]) == (tid, "[00:00] Привет")
    assert (asked["document_id"], asked["quote"]) == (None, None)
    assert (await client.get(f"{URL}/{asked['id']}")).json() == asked

    plain = (await client.get(URL)).json()["data"]
    assert [i["id"] for i in plain] == [chat["id"]]
    assert plain[0]["transcription_id"] is None
    mine = (await client.get(URL, params={"transcription": tid})).json()["data"]
    assert [(i["id"], i["transcription_id"]) for i in mine] == [(asked["id"], tid)]

    for _ in range(200):
        if (await client.get(f"/api/transcriptions/{tid}")).json()["status"] == "done":
            break
        await asyncio.sleep(0.01)
    assert (await client.delete(f"/api/transcriptions/{tid}")).status_code == 204
    assert (await client.get(f"{URL}/{asked['id']}")).status_code == 404


async def test_record_question_errors(make_client):
    client = await make_client()
    tid = await make_record(client)
    did = await make_document(client)
    base = {"title": "q", "settings": SETTINGS, "messages": [user()]}
    link = {"id": tid, "context": "к"}
    origin = {
        "source": "claude",
        "id": "1",
        "created_at": "2024-01-01T00:00:00Z",
        "updated_at": "2024-01-01T00:00:00Z",
    }
    for extra, status, param in (
        ({"transcription": {"id": str(uuid.uuid4()), "context": "к"}}, 404, "transcription.id"),
        ({"transcription": {"id": tid, "context": "  "}}, 400, "context"),
        ({"transcription": {"id": tid, "context": "я" * 200_001}}, 400, "context"),
        (
            {"transcription": link, "document": {"id": did, "quote": "ц", "context": "к"}},
            400,
            "transcription",
        ),
        ({"transcription": link, "imported": origin}, 400, "imported"),
    ):
        r = await client.post(URL, json={**base, **extra})
        assert (r.status_code, r.json()["error"]["param"]) == (status, param), r.text
    for params in ({"transcription": "x"}, {"transcription": tid, "document": did}):
        r = await client.get(URL, params=params)
        assert (r.status_code, r.json()["error"]["param"]) == (400, "transcription")


# --- ответы по архиву (этап 11) --------------------------------------------------------


def source(kind: str, sid: str, **place: object) -> dict[str, object]:
    empty = {"start": None, "end": None, "char_start": None, "char_end": None, "message": None}
    return {
        "kind": kind,
        "id": sid,
        "title": "План",
        "caption": "План › Сроки",
        "created_at": "2026-12-12T10:00:00+00:00",
        "text": "В марте",
        "score": 0.03,
        "speakers": [],
        **empty,
        **place,
    }


async def test_archive_answer_create_list_and_deleted_source(make_client):
    client = await make_client()
    did = await make_document(client)
    chat = await create(client)
    sources = [
        source("document", did, char_start=0, char_end=7),
        source("conversation", chat["id"], message=1),
    ]
    asked = await create(
        client, title="Когда запуск", search={"context": " [1] В марте ", "sources": sources}
    )
    assert asked["context"] == "[1] В марте"
    assert asked["sources"] == [{**s, "deleted": False} for s in sources]
    assert (asked["document_id"], asked["transcription_id"], asked["quote"]) == (None, None, None)
    assert (await client.get(f"{URL}/{asked['id']}")).json() == asked
    assert chat["sources"] is None

    plain = (await client.get(URL)).json()["data"]
    assert [i["id"] for i in plain] == [chat["id"]]
    mine = (await client.get(URL, params={"search": "true"})).json()["data"]
    assert [i["id"] for i in mine] == [asked["id"]]

    # ответ переживает источник: цитата остаётся, ссылка — нет
    assert (await client.delete(f"/api/documents/{did}")).status_code == 204
    kept = (await client.get(f"{URL}/{asked['id']}")).json()
    assert [(s["text"], s["deleted"]) for s in kept["sources"]] == [
        ("В марте", True),
        ("В марте", False),
    ]


async def test_archive_answer_errors(make_client):
    client = await make_client()
    did = await make_document(client)
    tid = await make_record(client)
    base = {"title": "q", "settings": SETTINGS, "messages": [user()]}
    item = source("document", did)
    link = {"context": "к", "sources": [item]}
    for extra, param in (
        ({"search": {**link, "context": " "}}, "context"),
        ({"search": {**link, "sources": []}}, "sources"),
        ({"search": {**link, "sources": [item] * 51}}, "sources"),
        ({"search": {**link, "sources": [{**item, "kind": "audio"}]}}, "kind"),
        ({"search": {**link, "sources": [{**item, "text": "a\x00"}]}}, "text"),
        ({"search": {**link, "sources": [{**item, "start": -1}]}}, "start"),
        ({"search": link, "document": {"id": did, "quote": "ц", "context": "к"}}, "search"),
        ({"search": link, "transcription": {"id": tid, "context": "к"}}, "search"),
        ({"search": link, "imported": IMPORTED}, "imported"),
    ):
        r = await client.post(URL, json={**base, **extra})
        assert (r.status_code, r.json()["error"]["param"]) == (400, param), r.text
    for params in ({"document": did}, {"transcription": tid}):
        r = await client.get(URL, params={"search": "true", **params})
        assert (r.status_code, r.json()["error"]["param"]) == (400, "search")


async def test_archive_answer_nan_is_400(make_client):
    """`NaN` — не JSON, но разборщик его принимает, а JSONB — нет."""
    client = await make_client()
    did = await make_document(client)
    link = {"context": "к", "sources": [source("document", did) | {"score": float("nan")}]}
    body = json.dumps({"title": "q", "settings": SETTINGS, "messages": [user()], "search": link})
    r = await client.post(URL, content=body, headers={"Content-Type": "application/json"})
    assert (r.status_code, r.json()["error"]["param"]) == (400, "score")


def variants(index: int, *others: list[dict[str, Any]]) -> dict[str, Any]:
    return {"variants": {"index": index, "others": list(others)}}


async def test_variants_survive_round_trip(make_client):
    client = await make_client()
    hidden = [user("Раньше", [IMAGE]), {**assistant("Б"), **variants(1, [assistant("А")])}]
    messages = [user(), assistant(), {**user("Теперь"), **variants(1, hidden)}]
    created = await create(client, messages=messages)
    # счётчик — только показанная ветка
    assert created["message_count"] == 3
    got = (await client.get(f"{URL}/{created['id']}")).json()
    assert got["messages"] == messages
    tail = [{**assistant("Новый"), **variants(0, [assistant("Старый")])}]
    r = await client.put(
        f"{URL}/{created['id']}/messages?from=1", json={"revision": 0, "messages": tail}
    )
    assert r.status_code == 200, r.text
    got = (await client.get(f"{URL}/{created['id']}")).json()
    assert got["messages"] == [user(), *tail]


@pytest.mark.parametrize(
    "bad",
    [
        variants(0),
        variants(0, []),
        variants(2, [assistant()]),
        variants(-1, [assistant()]),
        variants(0, [user()]),
        variants(0, [{**assistant(), "text": "\x00"}]),
        variants(0, *[[assistant()]] * 100),
    ],
)
async def test_bad_variants_rejected(make_client, bad):
    client = await make_client()
    r = await client.post(
        URL,
        json={"title": "а", "settings": SETTINGS, "messages": [user(), {**assistant(), **bad}]},
    )
    assert r.status_code == 400
