"""`/api/cloud…` и чат с облачными моделями OpenRouter (этап 13)."""

import asyncio
import stat
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from ai_gateway.backends.openrouter import parse_reasoning
from ai_gateway.cloud import (
    CloudConfig,
    CloudModel,
    CloudModelStore,
    CloudService,
    ConfigFile,
    SqlCloudModelStore,
)
from ai_gateway.db.engine import make_sessions
from ai_gateway.registry import CloudSpec, ModelRegistry
from tests.conftest import REGISTRY_DATA, GatewayClient, MakeClient
from tests.fakes import (
    CLOUD_KEY,
    FakeClock,
    FakeOpenRouter,
    InMemoryCloudModelStore,
    parse_sse,
)

PAID = {"model": "anthropic/claude", "name": "claude"}
FREE = {"model": "z-ai/glm:free", "name": "glm-free"}


def ask(name: str = "claude", **extra: object) -> dict[str, object]:
    return {"model": name, "messages": [{"role": "user", "content": "привет"}], **extra}


async def connect(make_client: MakeClient, *models: dict[str, str]) -> GatewayClient:
    client = await make_client()
    service: CloudService = client.app.state.cloud
    client.cloud.key = lambda: service.key
    r = await client.put("/api/cloud/key", json={"key": f" {CLOUD_KEY}\n"})
    assert r.status_code == 200, r.text
    for model in models:
        assert (await client.post("/api/cloud/models", json=model)).status_code == 201
    return client


async def test_not_connected(make_client):
    client = await make_client()
    body = (await client.get("/api/cloud")).json()
    assert body == {
        "connected": False,
        "key_hint": None,
        "key_from_env": False,
        "monthly_limit_usd": 10.0,
        "spent_usd": None,
        "private": True,
        "error": None,
        "models": [],
    }
    r = await client.post("/api/cloud/models", json=PAID)
    assert (r.status_code, r.json()["error"]["code"]) == (409, "cloud_not_connected")


async def test_key_is_checked_stored_privately_and_never_returned(make_client, tmp_path):
    client = await connect(make_client)
    r = await client.get("/api/cloud")
    assert CLOUD_KEY not in r.text
    assert (r.json()["connected"], r.json()["key_hint"], r.json()["spent_usd"]) == (
        True,
        "7777",
        1.5,
    )
    [path] = tmp_path.glob("data-*/secrets/cloud.json")
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    # неподходящий ключ прежний не заменяет; это не 401 — тот означает ключ самого шлюза
    r = await client.put("/api/cloud/key", json={"key": "sk-or-v1-wrong-key"})
    assert (r.status_code, r.json()["error"]["code"]) == (502, "cloud_key_rejected")
    assert (await client.get("/api/cloud")).json()["key_hint"] == "7777"
    for bad in ("", "коротко", "with space inside"):
        r = await client.put("/api/cloud/key", json={"key": bad})
        assert r.status_code == 400
        assert bad == "" or bad not in r.text


async def test_catalog_only_priced_chat_models(make_client):
    client = await make_client()
    data = (await client.get("/api/cloud/catalog")).json()["data"]
    assert [o["id"] for o in data] == ["anthropic/claude", "z-ai/glm:free"]
    assert data[0] == {
        "id": "anthropic/claude",
        "title": "Имя anthropic/claude",
        "context_length": 200_000,
        "input_price": 3.0,
        "output_price": 3.0,
        "vision": True,
        "tools": True,
        "efforts": ["low", "medium", "high", "xhigh", "max"],
        "default_effort": "medium",
    }
    assert (data[1]["efforts"], data[1]["default_effort"]) == ([], None)


async def test_model_in_config_chat_and_removal(make_client):
    client = await connect(make_client, PAID)
    models = (await client.get("/ui/config")).json()["models"]
    # облачная — последней: UI по умолчанию берёт первую
    assert models[-1] == {
        "id": "claude",
        "kind": "chat",
        "context_length": 200_000,
        "cloud": True,
        "efforts": ["low", "medium", "high", "xhigh", "max"],
        "default_effort": "medium",
    }
    r = await client.post("/v1/chat/completions", json=ask())
    assert r.status_code == 200
    assert r.json()["model"] == "claude"
    message = r.json()["choices"][0]["message"]
    assert (message["content"], message["reasoning_content"]) == ("ок", "думаю")
    assert client.cloud.requests[0]["model"] == "anthropic/claude"
    assert client.ollama.requests == []
    # занятые имена: облачное, локальное из реестра и алиас
    for name in ("claude", "qwen3-14b", "whisper-1"):
        r = await client.post("/api/cloud/models", json={**PAID, "name": name})
        assert (r.status_code, r.json()["error"]["code"]) == (409, "model_exists")
    assert (await client.delete("/api/cloud/models/claude")).status_code == 204
    assert (await client.delete("/api/cloud/models/claude")).status_code == 404
    assert (await client.post("/v1/chat/completions", json=ask())).status_code == 404


async def test_unknown_model_and_bad_name(make_client):
    client = await connect(make_client)
    r = await client.post("/api/cloud/models", json={"model": "нет/такой", "name": "x"})
    assert r.status_code == 404
    r = await client.post("/api/cloud/models", json={**PAID, "name": "Плохое имя"})
    assert r.status_code == 400


async def test_client_cannot_weaken_privacy_or_swap_model(make_client):
    client = await connect(make_client, PAID)
    body = ask(
        provider={"data_collection": "allow", "sort": "price"},
        models=["дорогая"],
        plugins=[{"id": "web"}],
        route="fallback",
    )
    await client.post("/v1/chat/completions", json=body)
    sent = client.cloud.requests[-1]
    assert sent["provider"] == {"data_collection": "deny", "sort": "price"}
    assert not {"models", "plugins", "route"} & set(sent)
    # разрешение даёт только владелец шлюза
    await client.patch("/api/cloud", json={"private": False})
    await client.post("/v1/chat/completions", json=ask())
    assert "provider" not in client.cloud.requests[-1]


@pytest.mark.parametrize("stream", [False, True])
async def test_limit_counts_cost_of_answers(make_client, stream):
    client = await connect(make_client, PAID, FREE)
    r = await client.patch("/api/cloud", json={"monthly_limit_usd": 1.9})
    assert r.json()["monthly_limit_usd"] == 1.9
    # 1.5 → 1.75 → 2.0: третий запрос уже не уходит
    for _ in range(2):
        r = await client.post("/v1/chat/completions", json=ask(stream=stream))
        assert r.status_code == 200
    assert (await client.get("/api/cloud")).json()["spent_usd"] == 2.0
    r = await client.post("/v1/chat/completions", json=ask(stream=stream))
    assert (r.status_code, r.json()["error"]["code"]) == (402, "spend_limit_exceeded")
    assert len(client.cloud.requests) == 2
    # бесплатной модели предел не мешает
    client.cloud.cost = 0
    r = await client.post("/v1/chat/completions", json=ask("glm-free", stream=stream))
    assert r.status_code == 200
    # расход спрашивали один раз — при вводе ключа
    assert client.cloud.usage_requests == 1


async def test_stream_events_and_unknown_cost_rechecks_usage(make_client):
    client = await connect(make_client, PAID)
    client.cloud.cost = None  # как при обрыве: итоговой суммы в ответе нет
    r = await client.post("/v1/chat/completions", json=ask(stream=True))
    events = parse_sse(r.content)
    assert events[0]["model"] == "claude"
    client.cloud.usage = 12.0
    r = await client.post("/v1/chat/completions", json=ask())
    assert r.json()["error"]["code"] == "spend_limit_exceeded"


@pytest.mark.parametrize(
    ("status", "expected", "code"),
    [
        (400, 400, "invalid_request_error"),
        (401, 502, "cloud_key_rejected"),
        (402, 402, "cloud_no_credits"),
        (403, 403, "cloud_forbidden"),
        (404, 503, "model_unavailable"),
        (408, 504, "upstream_timeout"),
        (429, 429, "rate_limited"),
        (500, 502, "upstream_error"),
        (503, 503, "model_unavailable"),
    ],
)
@pytest.mark.parametrize("stream", [False, True])
async def test_errors(make_client, status, expected, code, stream):
    client = await connect(make_client, PAID)
    client.cloud.failure = httpx.Response(
        status, json={"error": {"code": status, "message": "беда"}}, headers={"Retry-After": "7"}
    )
    r = await client.post("/v1/chat/completions", json=ask(stream=stream))
    assert (r.status_code, r.json()["error"]["code"]) == (expected, code)
    if status == 429:
        assert r.headers["retry-after"] == "7"


async def test_removing_key_hides_models_and_new_key_returns_them(make_client):
    client = await connect(make_client, PAID)
    assert (await client.delete("/api/cloud/key")).status_code == 204
    body = (await client.get("/api/cloud")).json()
    assert (body["connected"], [m["name"] for m in body["models"]]) == (False, ["claude"])
    assert (await client.post("/v1/chat/completions", json=ask())).status_code == 404
    await client.put("/api/cloud/key", json={"key": CLOUD_KEY})
    assert (await client.post("/v1/chat/completions", json=ask())).status_code == 200


async def test_settings_validation(make_client):
    client = await make_client()
    for bad in ({"monthly_limit_usd": -1}, {"unknown": 1}):
        assert (await client.patch("/api/cloud", json=bad)).status_code == 400


def make_service(
    tmp_path: Path, router: FakeOpenRouter, **options: Any
) -> tuple[CloudService, ModelRegistry]:
    registry = ModelRegistry.from_dict(REGISTRY_DATA, default_ttl=600)
    service = CloudService(
        store=options.pop("store", InMemoryCloudModelStore()),
        registry=registry,
        file=ConfigFile(tmp_path / "secrets" / "cloud.json"),
        client=router.client,
        **options,
    )
    router.key = lambda: service.key
    return service, registry


async def test_env_key_wins_and_cannot_be_changed(tmp_path):
    router = FakeOpenRouter()
    service, _ = make_service(tmp_path, router, env_key=CLOUD_KEY)
    state = await service.state()
    assert (state.connected, state.key_from_env) == (True, True)
    with pytest.raises(Exception, match="AIGW_OPENROUTER_API_KEY"):
        await service.set_key("sk-or-v1-other-key")
    with pytest.raises(Exception, match="AIGW_OPENROUTER_API_KEY"):
        await service.remove_key()
    assert not (tmp_path / "secrets").exists()


async def test_usage_cache_lag_and_new_month(tmp_path):
    router, clock = FakeOpenRouter(), FakeClock()
    today = [datetime(2026, 12, 31, tzinfo=UTC)]
    service, _ = make_service(
        tmp_path, router, env_key=CLOUD_KEY, clock=clock, now=lambda: today[0]
    )
    assert (await service.state()).spent_usd == 1.5
    clock.advance(61)
    router.usage = 1.0  # OpenRouter отстаёт: известный расход не уменьшается
    assert (await service.state()).spent_usd == 1.5
    today[0] = datetime(2027, 1, 1, tzinfo=UTC)
    router.usage = 0.0
    assert (await service.state()).spent_usd == 0.0


async def test_restore_skips_name_taken_by_local_model(tmp_path):
    store = InMemoryCloudModelStore()
    await store.add(CloudModel("qwen3-14b", "a/b", "B", 8192, 1, 1, False))
    await store.add(CloudModel("c", "a/c", "C", 8192, 1, 1, False))
    service, registry = make_service(tmp_path, FakeOpenRouter(), env_key=CLOUD_KEY, store=store)
    await service.restore()
    assert registry.resolve("qwen3-14b", "chat").model == "qwen3:14b"
    assert registry.resolve("c", "chat").model == "a/c"


ALL = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


@pytest.mark.parametrize(
    ("reasoning", "parameters", "expected"),
    [
        # не рассуждает: выбирать нечего
        (None, ["tools"], ((), None)),
        ({"mandatory": False}, ["tools"], ((), None)),
        # рассуждает, но уровней каталог не называет — неизвестно
        (None, ["reasoning"], (None, None)),
        ({"mandatory": False}, ["reasoning"], (None, None)),
        ({"mandatory": False, "default_enabled": False}, ["reasoning"], (None, "none")),
        # отключить нельзя и уровней нет
        ({"mandatory": True}, ["reasoning"], ((), None)),
        # null — принимаются все
        ({"supported_efforts": None}, ["reasoning"], (ALL, None)),
        ({"supported_efforts": None, "mandatory": True}, ["reasoning"], (ALL[1:], None)),
        # незнакомый уровень пропускается, порядок — от слабого к сильному
        (
            {
                "supported_efforts": ["ultra", "high", "low", "none"],
                "default_effort": "high",
                "default_enabled": True,
            },
            ["reasoning"],
            (("none", "low", "high"), "high"),
        ),
        # уровень есть, но сами по себе рассуждения выключены
        (
            {
                "supported_efforts": ["high", "none"],
                "default_effort": "high",
                "default_enabled": False,
            },
            ["reasoning"],
            (("none", "high"), "none"),
        ),
        # включены ли по умолчанию — не сказано: не обещаем
        (
            {"supported_efforts": ["high", "none"], "default_effort": "high", "mandatory": False},
            ["reasoning"],
            (("none", "high"), None),
        ),
        ({"supported_efforts": "high"}, ["reasoning"], (None, None)),
    ],
)
def test_parse_reasoning(reasoning, parameters, expected):
    assert parse_reasoning(reasoning, parameters) == expected


async def test_efforts_are_passed_to_cloud_and_kept_in_conversation(make_client):
    client = await connect(make_client, PAID)
    await client.post("/v1/chat/completions", json=ask(reasoning_effort="max"))
    assert client.cloud.requests[-1]["reasoning_effort"] == "max"
    settings = {
        "model": "claude",
        "system_prompt": "",
        "temperature": None,
        "max_tokens": None,
        "reasoning_effort": "xhigh",
    }
    r = await client.post(
        "/api/conversations",
        json={"title": "т", "settings": settings, "messages": [{"role": "user", "text": "в"}]},
    )
    assert r.status_code == 201, r.text
    saved = (await client.get(f"/api/conversations/{r.json()['id']}")).json()
    assert saved["settings"]["reasoning_effort"] == "xhigh"


async def test_refresh_fills_efforts_of_models_added_earlier(tmp_path):
    store = InMemoryCloudModelStore()
    await store.add(CloudModel("old", "anthropic/claude", "Claude", 200_000, 3, 3, True))
    await store.add(CloudModel("gone", "a/исчезла", "Нет", 8192, 1, 1, False))
    router = FakeOpenRouter()
    service, registry = make_service(tmp_path, router, store=store, env_key=CLOUD_KEY)
    await service.restore()
    before = registry.resolve("old", "chat")
    assert isinstance(before, CloudSpec) and before.efforts is None
    await service.refresh()
    spec = registry.resolve("old", "chat")
    assert isinstance(spec, CloudSpec)
    assert (spec.efforts, spec.default_effort) == (ALL[2:], "medium")
    # модели, которой в каталоге больше нет, это не касается
    assert (await store.list())[1].efforts is None
    assert registry.has("gone")


async def test_refresh_without_key_or_network_is_silent(tmp_path):
    store = InMemoryCloudModelStore()
    await store.add(CloudModel("old", "anthropic/claude", "Claude", 200_000, 3, 3, True))
    router = FakeOpenRouter()
    service, _ = make_service(tmp_path, router, store=store)
    await service.refresh()
    assert router.catalog_requests == 0
    router.offers = None
    service, registry = make_service(tmp_path, router, store=store, env_key=CLOUD_KEY)
    await service.restore()
    await service.refresh()
    assert router.catalog_requests == 1
    assert registry.has("old")


def test_broken_file_is_not_fatal(tmp_path):
    path = tmp_path / "cloud.json"
    path.write_text('{"api_key": 5}', encoding="utf-8")
    assert ConfigFile(path).load() == CloudConfig()


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> CloudModelStore:
    if request.param == "memory":
        return InMemoryCloudModelStore()
    return SqlCloudModelStore(make_sessions(request.getfixturevalue("pg_engine")))


async def test_store(store):
    first = CloudModel("claude", "anthropic/claude", "Claude", 1_000_000, 3.0, 15.5, True)
    second = CloudModel("glm", "z-ai/glm:free", "GLM", 200_000, 0.0, 0.0, False)
    await store.add(first)
    await asyncio.sleep(0.01)
    await store.add(second)
    assert await store.list() == [first, second]
    assert (first.free, second.free) == (False, True)
    await store.set_reasoning("claude", ("low", "max"), "low")
    await store.set_reasoning("glm", (), None)
    [first, second] = await store.list()
    assert (first.efforts, first.default_effort) == (("low", "max"), "low")
    assert (second.efforts, second.default_effort) == ((), None)
    await store.delete("claude")
    await store.delete("claude")
    assert await store.list() == [second]
