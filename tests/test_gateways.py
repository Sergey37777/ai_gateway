"""`/api/gateways…` и чат с моделями сторонних шлюзов (этап 14)."""

import asyncio
import json
import stat
import uuid
from pathlib import Path

import httpx
import pytest
from loguru import logger

from ai_gateway.backends.custom import CustomGateway, ListedModel, candidate_urls
from ai_gateway.db.engine import make_sessions
from ai_gateway.errors import GatewayError
from ai_gateway.gateways import (
    Gateway,
    GatewayModel,
    GatewayService,
    GatewayStore,
    KeysFile,
    SqlGatewayStore,
    StoredKey,
)
from ai_gateway.registry import GatewaySpec, ModelRegistry
from tests.conftest import REGISTRY_DATA, GatewayClient, MakeClient
from tests.fakes import (
    CUSTOM_KEY,
    CUSTOM_URL,
    FakeCustomGateway,
    InMemoryGatewayStore,
    parse_sse,
)

MODEL = {"model": "anthropic/claude:beta", "name": "claude", "context_length": 100_000}


def ask(name: str = "claude", **extra: object) -> dict[str, object]:
    return {"model": name, "messages": [{"role": "user", "content": "привет"}], **extra}


async def connect(make_client: MakeClient, *models: dict[str, object]) -> tuple[GatewayClient, str]:
    client = await make_client()
    body = {"name": "Мой", "url": CUSTOM_URL, "key": f" {CUSTOM_KEY}\n"}
    r = await client.post("/api/gateways", json=body)
    assert r.status_code == 201, r.text
    gid = r.json()["id"]
    for model in models:
        r = await client.post(f"/api/gateways/{gid}/models", json=model)
        assert r.status_code == 201, r.text
    return client, gid


async def listed(client: GatewayClient) -> list[dict[str, object]]:
    data: list[dict[str, object]] = (await client.get("/api/gateways")).json()["data"]
    return data


# --- адрес -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("https://a.example", ["https://a.example/v1", "https://a.example"]),
        (" https://a.example/ ", ["https://a.example/v1", "https://a.example"]),
        ("a.example/v1", ["https://a.example/v1"]),
        ("https://a.example/v1/", ["https://a.example/v1"]),
        ("https://a.example/v1/chat/completions", ["https://a.example/v1"]),
        ("https://a.example/v1/models", ["https://a.example/v1"]),
        ("https://a.example/api", ["https://a.example/api", "https://a.example/api/v1"]),
        ("http://192.168.1.5:1234/v1", ["http://192.168.1.5:1234/v1"]),
        ("https://a.example/api/paas/v4", ["https://a.example/api/paas/v4"]),
    ],
)
def test_candidate_urls(raw, expected):
    assert candidate_urls(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["", "ftp://a.example", "https://u:p@a.example", "https://a.example/v1?key=1", "https://",
     "https://a.example:порт", "https://a b.example", "https://a.example/#x"],
)  # fmt: skip
def test_bad_urls(raw):
    with pytest.raises(GatewayError) as caught:
        candidate_urls(raw)
    assert (caught.value.status_code, caught.value.param) == (400, "url")


# --- клиент ------------------------------------------------------------------------------------


def gateway(answer: httpx.Response | Exception, key: str | None = CUSTOM_KEY) -> CustomGateway:
    def handle(_request: httpx.Request) -> httpx.Response:
        if isinstance(answer, Exception):
            raise answer
        return answer

    client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    return CustomGateway(client, name="Мой", url=CUSTOM_URL, key=key)


SPEC = GatewaySpec(
    name="claude", model="c", context_length=8192, gateway_id=uuid.uuid4(), provider="Мой"
)


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        (
            {"data": [{"id": "a", "context_length": 8192}, {"id": "b"}, {"x": 1}, None]},
            [ListedModel("a", 8192), ListedModel("b", None)],
        ),
        ([{"id": "a", "context_window": 4096}], [ListedModel("a", 4096)]),
        ({"models": ["a", {"id": "b", "max_model_len": 2048}]},
         [ListedModel("a", None), ListedModel("b", 2048)]),
        # окно с ошибкой не мешает модели
        ({"data": [{"id": "a", "context_length": "много"}, {"id": "b", "context_length": 0}]},
         [ListedModel("a", None), ListedModel("b", None)]),
        ({"data": []}, []),
        ({"ok": True}, None),
        ("нет", None),
    ],
)  # fmt: skip
async def test_catalog_formats(body, expected):
    assert await gateway(httpx.Response(200, json=body)).catalog() == expected


@pytest.mark.parametrize("status", [403, 404, 405, 500])
async def test_no_catalog_is_not_an_error(status):
    assert await gateway(httpx.Response(status, text="<html>")).catalog() is None
    assert await gateway(httpx.Response(200, text="<html>")).catalog() is None


async def test_catalog_failures():
    with pytest.raises(GatewayError) as caught:
        await gateway(httpx.Response(401, json={"error": "плохой ключ"})).catalog()
    assert caught.value.code == "gateway_key_rejected"
    with pytest.raises(GatewayError) as caught:
        await gateway(httpx.ConnectError("нет")).catalog()
    assert caught.value.code == "model_unavailable"
    moved = httpx.Response(301, headers={"Location": "https://b.example/v1/models"})
    with pytest.raises(GatewayError) as caught:
        await gateway(moved).catalog()
    # ключ на чужой адрес сам не уходит: куда ведёт — решает человек
    assert "b.example" in caught.value.message


async def test_key_never_leaks_from_error():
    lines: list[str] = []
    logger.add(lines.append, level="DEBUG")
    echo = httpx.Response(400, json={"error": {"message": f"ключ {CUSTOM_KEY} не подходит"}})
    with pytest.raises(GatewayError) as caught:
        await gateway(echo).complete(SPEC, {})
    with pytest.raises(GatewayError):
        await gateway(httpx.Response(200, text=f"<b>{CUSTOM_KEY}</b>")).complete(SPEC, {})
    assert "не подходит" in caught.value.message
    assert len(lines) == 2
    assert CUSTOM_KEY not in caught.value.message + "".join(lines)


@pytest.mark.parametrize("body", ['{"choices": [], "message": "x"}', "<html>", ""])
async def test_stream_without_events_is_an_error(body):
    with pytest.raises(GatewayError) as caught:
        async with gateway(httpx.Response(200, text=body)).stream(SPEC, {}) as chunks:
            _ = [chunk async for chunk in chunks]
    assert caught.value.code == "upstream_error"


@pytest.mark.parametrize("body", [{"error": {"message": "беда"}}, {"ok": True}])
async def test_answer_without_choices_is_an_error(body):
    with pytest.raises(GatewayError) as caught:
        await gateway(httpx.Response(200, json=body)).complete(SPEC, {})
    assert caught.value.code == "upstream_error"


# --- API ---------------------------------------------------------------------------------------


async def test_create_and_list(make_client, tmp_path):
    client, gid = await connect(make_client, MODEL)
    r = await client.get("/api/gateways")
    assert CUSTOM_KEY not in r.text
    assert r.json()["data"] == [
        {"id": gid, "name": "Мой", "url": CUSTOM_URL, "key_hint": CUSTOM_KEY[-4:],
         "models": [MODEL]}
    ]  # fmt: skip
    [path] = tmp_path.glob("data-*/secrets/gateways.json")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # OpenRouter сторонний шлюз не касается
    assert (await client.get("/api/cloud")).json()["connected"] is False


async def test_address_is_found_by_model_list(make_client):
    client = await make_client()
    raw = CUSTOM_URL.removesuffix("/v1")
    r = await client.post("/api/gateways", json={"name": "Мой", "url": raw, "key": CUSTOM_KEY})
    assert r.json()["url"] == CUSTOM_URL


@pytest.mark.parametrize(
    ("patch", "status", "code"),
    [
        ({"name": "  "}, 400, "invalid_request_error"),
        ({"name": "я" * 41}, 400, "invalid_request_error"),
        ({"url": "ftp://a"}, 400, "invalid_request_error"),
        ({"key": "два слова"}, 400, "invalid_request_error"),
        ({"key": "wrong"}, 502, "gateway_key_rejected"),
        ({"url": "https://down.example/v1"}, 503, "model_unavailable"),
        ({"лишнее": 1}, 400, None),
    ],
)
async def test_bad_gateway_is_not_saved(make_client, patch, status, code):
    client = await make_client()
    body = {"name": "Мой", "url": CUSTOM_URL, "key": CUSTOM_KEY, **patch}
    r = await client.post("/api/gateways", json=body)
    assert r.status_code == status, r.text
    if code is not None:
        assert r.json()["error"]["code"] == code
    assert await listed(client) == []


async def test_names_are_unique(make_client):
    client, gid = await connect(make_client)
    body = {"name": " мой ", "url": CUSTOM_URL, "key": CUSTOM_KEY}
    r = await client.post("/api/gateways", json=body)
    assert (r.status_code, r.json()["error"]["code"]) == (409, "gateway_exists")
    # своё же имя в другом регистре — можно
    r = await client.patch(f"/api/gateways/{gid}", json={"name": "МОЙ"})
    assert (r.status_code, r.json()["name"]) == (200, "МОЙ")


async def test_new_address_needs_the_key_again(make_client):
    client, gid = await connect(make_client, MODEL)
    before = len(client.custom.auth)
    r = await client.patch(f"/api/gateways/{gid}", json={"url": "https://other.example/v1"})
    assert (r.status_code, r.json()["error"]["code"]) == (400, "key_required")
    assert len(client.custom.auth) == before
    # тот же адрес, записанный иначе, — не смена
    r = await client.patch(f"/api/gateways/{gid}", json={"url": f"{CUSTOM_URL}/chat/completions"})
    assert (r.status_code, r.json()["key_hint"]) == (200, CUSTOM_KEY[-4:])
    # явно без ключа
    body = {"url": "https://other.example/v1", "key": None}
    r = await client.patch(f"/api/gateways/{gid}", json=body)
    assert (r.json()["url"], r.json()["key_hint"]) == ("https://other.example/v1", None)
    assert client.custom.auth[-1] is None
    await client.post("/v1/chat/completions", json=ask())
    assert client.custom.auth[-1] is None


async def test_catalog_and_manual_model(make_client):
    client, gid = await connect(make_client)
    body = (await client.get(f"/api/gateways/{gid}/catalog")).json()
    assert body == {
        "listed": True,
        "data": [
            {"id": "gpt", "context_length": 128_000},
            {"id": "claude", "context_length": None},
        ],
    }
    client.custom.models = None
    body = (await client.get(f"/api/gateways/{gid}/catalog")).json()
    assert body == {"listed": False, "data": []}
    r = await client.post(f"/api/gateways/{gid}/models", json=MODEL)
    assert (r.status_code, r.json()) == (201, MODEL)


@pytest.mark.parametrize(
    "patch",
    [{"name": "Плохое имя"}, {"model": " "}, {"model": "x" * 201}, {"context_length": 100}],
)
async def test_bad_model(make_client, patch):
    client, gid = await connect(make_client)
    r = await client.post(f"/api/gateways/{gid}/models", json={**MODEL, **patch})
    assert r.status_code == 400


async def test_model_in_config_chat_and_removal(make_client):
    client, gid = await connect(make_client, MODEL)
    models = (await client.get("/ui/config")).json()["models"]
    assert models[-1] == {
        "id": "claude",
        "kind": "chat",
        "context_length": 100_000,
        "cloud": True,
        "provider": "Мой",
    }
    r = await client.post("/v1/chat/completions", json=ask(temperature=0.5))
    assert (r.status_code, r.json()["model"]) == (200, "claude")
    message = r.json()["choices"][0]["message"]
    assert (message["content"], message["reasoning_content"]) == ("ок", "думаю")
    sent = client.custom.requests[-1]
    assert (sent["model"], sent["temperature"]) == ("anthropic/claude:beta", 0.5)
    assert "provider" not in sent
    assert client.custom.auth[-1] == f"Bearer {CUSTOM_KEY}"
    assert (client.ollama.requests, client.cloud.requests) == ([], [])

    r = await client.post("/v1/chat/completions", json=ask(stream=True))
    events = parse_sse(r.content)
    assert events[0]["model"] == "claude"
    choices = events[0]["choices"]
    assert isinstance(choices, list)
    assert choices[0]["delta"] == {"content": "ок"}

    for name in ("claude", "qwen3-14b", "whisper-1"):
        r = await client.post(f"/api/gateways/{gid}/models", json={**MODEL, "name": name})
        assert (r.status_code, r.json()["error"]["code"]) == (409, "model_exists")
    assert (await client.delete("/api/gateways/models/claude")).status_code == 204
    assert (await client.delete("/api/gateways/models/claude")).status_code == 404
    assert (await client.post("/v1/chat/completions", json=ask())).status_code == 404


async def test_removing_gateway_removes_models_and_key(make_client, tmp_path):
    client, gid = await connect(make_client, MODEL)
    assert (await client.delete(f"/api/gateways/{gid}")).status_code == 204
    assert (await client.delete(f"/api/gateways/{gid}")).status_code == 404
    assert await listed(client) == []
    assert (await client.post("/v1/chat/completions", json=ask())).status_code == 404
    [path] = tmp_path.glob("data-*/secrets/gateways.json")
    assert CUSTOM_KEY not in path.read_text(encoding="utf-8")
    for method, url in (("GET", "catalog"), ("POST", "models")):
        r = await client.request(method, f"/api/gateways/{gid}/{url}", json=MODEL)
        assert (r.status_code, r.json()["error"]["code"]) == (404, "gateway_not_found")


async def test_check_sends_one_short_request(make_client):
    client, _ = await connect(make_client, MODEL)
    assert client.custom.requests == []
    r = await client.post("/api/gateways/models/claude/check")
    # имя, которым шлюз назвал модель сам: видно, если подменил
    assert r.json() == {"reply": "ок", "model": "другая"}
    [sent] = client.custom.requests
    assert (sent["model"], sent["max_tokens"]) == ("anthropic/claude:beta", 16)
    assert (await client.post("/api/gateways/models/нет/check")).status_code == 404


@pytest.mark.parametrize(
    ("status", "expected", "code"),
    [
        (400, 400, "invalid_request_error"),
        (401, 502, "gateway_key_rejected"),
        (402, 402, "gateway_no_credits"),
        (403, 403, "gateway_forbidden"),
        (404, 503, "model_unavailable"),
        (408, 504, "upstream_timeout"),
        (429, 429, "rate_limited"),
        (500, 502, "upstream_error"),
        (503, 503, "model_unavailable"),
    ],
)
@pytest.mark.parametrize("stream", [False, True])
async def test_errors(make_client, status, expected, code, stream):
    client, _ = await connect(make_client, MODEL)
    client.custom.failure = httpx.Response(
        status, json={"error": {"message": "беда"}}, headers={"Retry-After": "7"}
    )
    r = await client.post("/v1/chat/completions", json=ask(stream=stream))
    assert (r.status_code, r.json()["error"]["code"]) == (expected, code)
    if status == 429:
        assert r.headers["retry-after"] == "7"


async def test_requires_gateway_key(make_client):
    client = await make_client(api_key="k")
    assert (await client.get("/api/gateways")).status_code == 401


# --- перезапуск и хранение ---------------------------------------------------------------------


def service(tmp_path: Path, store: GatewayStore, fake: FakeCustomGateway) -> GatewayService:
    return GatewayService(
        store=store,
        registry=ModelRegistry.from_dict(REGISTRY_DATA, default_ttl=600),
        file=KeysFile(tmp_path / "secrets" / "gateways.json"),
        client=httpx.AsyncClient(transport=fake.transport),
    )


async def test_restart_restores_models_and_foreign_address_gets_no_key(tmp_path):
    store, fake = InMemoryGatewayStore(), FakeCustomGateway()
    first = service(tmp_path, store, fake)
    created = await first.create("Мой", CUSTOM_URL, CUSTOM_KEY)
    await first.add_model(created.id, "gpt", "gpt", 8192)

    second = service(tmp_path, store, fake)
    await second.restore()
    spec = second._registry.resolve("gpt", "chat")
    assert isinstance(spec, GatewaySpec)
    await second.complete(spec, {"stream": False})
    assert fake.auth[-1] == f"Bearer {CUSTOM_KEY}"

    # база из старой копии: адрес другой — ключ туда не уходит
    await store.update(Gateway(created.id, "Мой", "https://other.example/v1"))
    third = service(tmp_path, store, fake)
    await third.restore()
    assert (await third.states())[0].key_hint is None
    await third.complete(spec, {"stream": False})
    assert fake.auth[-1] is None


async def test_name_taken_by_disconnected_cloud_model(tmp_path):
    fake = FakeCustomGateway()

    async def taken() -> set[str]:
        return {"claude"}

    target = service(tmp_path, InMemoryGatewayStore(), fake)
    target._taken = taken
    created = await target.create("Мой", CUSTOM_URL, CUSTOM_KEY)
    with pytest.raises(GatewayError) as caught:
        await target.add_model(created.id, "gpt", "claude", 8192)
    assert caught.value.code == "model_exists"


def test_broken_keys_file_is_not_fatal(tmp_path):
    path = tmp_path / "gateways.json"
    path.write_text(json.dumps({"x": {"url": 5}}), encoding="utf-8")
    assert KeysFile(path).load() == {}
    KeysFile(path).save({"x": StoredKey(url="u", key="k")})
    assert KeysFile(path).load() == {"x": StoredKey(url="u", key="k")}


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> GatewayStore:
    if request.param == "memory":
        return InMemoryGatewayStore()
    return SqlGatewayStore(make_sessions(request.getfixturevalue("pg_engine")))


async def test_store(store):
    first = Gateway(uuid.uuid4(), "А", "https://a.example/v1")
    second = Gateway(uuid.uuid4(), "Б", "https://b.example/v1")
    await store.add(first)
    await asyncio.sleep(0.01)
    await store.add(second)
    assert await store.gateways() == [first, second]
    one = GatewayModel("one", first.id, "vendor/one", 8192)
    two = GatewayModel("two", second.id, "two", 32_768)
    await store.add_model(one)
    await asyncio.sleep(0.01)
    await store.add_model(two)
    assert await store.models() == [one, two]
    renamed = Gateway(first.id, "В", "https://c.example/v1")
    await store.update(renamed)
    assert await store.gateways() == [renamed, second]
    await store.delete(first.id)
    await store.delete(first.id)
    assert (await store.gateways(), await store.models()) == ([second], [two])
    await store.delete_model("two")
    assert await store.models() == []
