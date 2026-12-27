"""`/api/gpu`, `/api/catalog…`, `/api/models…` (этап 12)."""

import asyncio
from typing import Any

import pytest

from ai_gateway.installed import InstalledModel
from tests.conftest import GatewayClient

SOURCE = "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M"
BODY = {"source": SOURCE, "name": "qwen3-8b", "context_length": 8192}
HF_BUG = "http: no Location header in response"


async def settle(client: GatewayClient) -> dict[str, Any]:
    """Ждёт конца фоновых установок и проверок."""
    for _ in range(500):
        await asyncio.sleep(0.002)
        body: dict[str, Any] = (await client.get("/api/models")).json()
        busy = [i for i in body["installs"] if i["stage"] != "failed"]
        if not busy and not any(m["checking"] for m in body["data"]):
            return body
    raise AssertionError("установка не закончилась")


async def test_install_check_and_use(make_client):
    client = await make_client()
    r = await client.post("/api/models", json=BODY)
    assert r.status_code == 202
    assert r.json()["stage"] == "queued"
    body = await settle(client)
    [model] = body["data"]
    assert body["installs"] == []
    assert (model["name"], model["context_length"], model["max_context_length"]) == (
        "qwen3-8b",
        8192,
        40960,
    )
    assert model["check"]["vram_mb"] == 6000
    assert model["check"]["tokens_per_second"] == 60.0
    assert model["partly_in_ram"] is False
    # базовый тег убран, окно закреплено, память освобождена
    assert set(client.server.models) == {"gemma4:12b", "aigw/qwen3-8b:latest"}
    assert client.server.models["aigw/qwen3-8b:latest"]["num_ctx"] == 8192
    assert client.server.loaded == []
    # модель сразу доступна чату и UI
    config = (await client.get("/ui/config")).json()
    assert {"id": "qwen3-8b", "kind": "chat", "context_length": 8192} in config["models"]
    assert "qwen3-8b" in [m["id"] for m in (await client.get("/v1/models")).json()["data"]]


async def test_hf_pull_bug_is_bypassed(make_client):
    client = await make_client()
    client.server.pull_error = HF_BUG
    await client.post("/api/models", json=BODY)
    body = await settle(client)
    assert [m["name"] for m in body["data"]] == ["qwen3-8b"]
    [created] = client.server.created
    # веса уже скачаны, проектор перелит шлюзом; параметры модели сохранены
    assert created["files"] == {
        "model.gguf": "sha256:" + "a" * 64,
        "mmproj.gguf": "sha256:" + "b" * 64,
    }
    assert created["parameters"] == {"stop": ["<|im_end|>"], "num_ctx": 8192}
    assert "sha256:" + "b" * 64 in client.server.blobs


async def test_failed_install_stays_visible_and_can_be_retried(make_client):
    client = await make_client()
    client.server.pull_error = "no space left on device"
    await client.post("/api/models", json=BODY)
    body = await settle(client)
    [failed] = body["installs"]
    assert (failed["stage"], failed["error"]) == ("failed", "no space left on device")
    assert body["data"] == []
    client.server.pull_error = None
    assert (await client.post("/api/models", json=BODY)).status_code == 202
    body = await settle(client)
    assert (len(body["data"]), body["installs"]) == (1, [])


async def test_dismiss_failed_install(make_client):
    client = await make_client()
    client.server.pull_error = "boom"
    await client.post("/api/models", json=BODY)
    await settle(client)
    assert (await client.delete("/api/models/qwen3-8b")).status_code == 204
    assert (await client.get("/api/models")).json()["installs"] == []


async def test_cancel_download(make_client):
    client = await make_client()
    client.server.pull_gate = asyncio.Event()
    await client.post("/api/models", json=BODY)
    for _ in range(200):
        await asyncio.sleep(0.002)
        [state] = (await client.get("/api/models")).json()["installs"]
        if state["completed"]:
            break
    assert (state["stage"], state["completed"]) == ("downloading", 500)
    assert (await client.post("/api/models", json=BODY)).status_code == 409
    assert (await client.delete("/api/models/qwen3-8b")).status_code == 204
    body = (await client.get("/api/models")).json()
    assert (body["installs"], body["data"]) == ([], [])
    assert set(client.server.models) == {"gemma4:12b"}


async def test_model_that_does_not_start_is_kept_with_error(make_client):
    client = await make_client()
    client.server.load_error = "unknown model architecture: 'x'"
    await client.post("/api/models", json=BODY)
    [model] = (await settle(client))["data"]
    assert model["check"]["error"] == "unknown model architecture: 'x'"
    client.server.load_error = None
    assert (await client.post("/api/models/qwen3-8b/check")).status_code == 202
    [model] = (await settle(client))["data"]
    assert model["check"]["error"] is None


async def test_existing_ollama_model_with_other_context(make_client):
    client = await make_client()
    listed = (await client.get("/api/models")).json()["ollama"]
    assert listed == [{"source": "gemma4:12b", "size": 8_000_000_000}]
    info = (await client.get("/api/catalog/model", params={"source": "gemma4:12b"})).json()
    assert [v["tag"] for v in info["variants"]] == ["12b"]
    assert client.hub.requests == []  # скачанную модель описывает сама Ollama
    body = {"source": "gemma4:12b", "name": "gemma-long", "context_length": 40960}
    client.server.model_mb = 1000  # заняла куда меньше весов — остальное в RAM
    await client.post("/api/models", json=body)
    [model] = (await settle(client))["data"]
    assert model["partly_in_ram"] is True
    # исходная модель пользователя цела — и после удаления производной
    assert "gemma4:12b" in client.server.models
    assert (await client.delete("/api/models/gemma-long")).status_code == 204
    assert set(client.server.models) == {"gemma4:12b"}
    config = (await client.get("/ui/config")).json()
    assert "gemma-long" not in [m["id"] for m in config["models"]]


async def test_change_context(make_client):
    client = await make_client()
    await client.post("/api/models", json=BODY)
    await settle(client)
    r = await client.patch("/api/models/qwen3-8b", json={"context_length": 16384})
    assert r.status_code == 202
    [model] = (await settle(client))["data"]
    assert model["context_length"] == 16384
    assert model["check"] is not None  # проверена заново
    assert client.server.models["aigw/qwen3-8b:latest"]["num_ctx"] == 16384
    config = (await client.get("/ui/config")).json()
    assert {"id": "qwen3-8b", "kind": "chat", "context_length": 16384} in config["models"]
    r = await client.patch("/api/models/qwen3-8b", json={"context_length": 50000})
    assert (r.status_code, r.json()["error"]["param"]) == (400, "context_length")


@pytest.mark.parametrize(
    ("change", "status"),
    [
        ({"name": "qwen3-14b"}, 409),  # модель из models.yaml
        ({"name": "gpt-4o-mini"}, 409),  # алиас
        ({"name": "Плохое имя"}, 400),
        ({"name": "a/b"}, 400),
        ({"context_length": 100}, 400),
        ({"source": "hf.co/unsloth/Qwen3-8B-GGUF"}, 400),
        ({"source": "http://evil.com/x"}, 400),
    ],
)
async def test_install_validation(make_client, change, status):
    client = await make_client()
    r = await client.post("/api/models", json={**BODY, **change})
    assert r.status_code == status
    assert (await client.get("/api/models")).json()["installs"] == []


async def test_context_over_limit_fails_before_download(make_client):
    client = await make_client()
    await client.post("/api/models", json={**BODY, "context_length": 65536})
    [failed] = (await settle(client))["installs"]
    assert "40960" in failed["error"]
    assert client.server.blobs == set()


async def test_registry_models_are_not_managed(make_client):
    client = await make_client()
    assert (await client.delete("/api/models/qwen3-14b")).status_code == 404
    assert (await client.post("/api/models/qwen3-14b/check")).status_code == 404


async def test_check_refused_while_transcribing(make_client):
    client = await make_client()
    await client.post("/api/models", json=BODY)
    await settle(client)
    manager = client.app.state.manager
    async with manager.acquire("whisper-large-v3-turbo"):
        r = await client.post("/api/models/qwen3-8b/check")
    assert (r.status_code, r.json()["error"]["code"]) == (409, "invalid_state")


async def test_gpu_baseline_is_remembered(make_client):
    client = await make_client()
    client.server.loaded = ["gemma4:12b"]
    body = (await client.get("/api/gpu")).json()
    assert body["gpu"] == {"name": "RTX", "total_mb": 16303, "used_mb": 8300}
    assert (body["baseline_mb"], body["baseline_known"]) == (8300, False)
    client.server.loaded = []
    await client.get("/api/gpu")
    client.server.loaded = ["gemma4:12b"]
    body = (await client.get("/api/gpu")).json()
    assert (body["baseline_mb"], body["baseline_known"]) == (2300, True)
    assert body["whisper_mb"] == 2300


async def test_catalog(make_client):
    client = await make_client()
    items = (await client.get("/api/catalog", params={"q": "qwen"})).json()["data"]
    assert "hf.co/unsloth/Qwen3-8B-GGUF" in [i["source"] for i in items]
    r = await client.get("/api/catalog/model", params={"source": "hf.co/unsloth/Qwen3-8B-GGUF"})
    body = r.json()
    assert body["context_length"] == 40960
    assert body["context"][0] == {"tokens": 4096, "bytes": 4096 * 147_456}
    assert body["variants"][1]["base_bytes"] == 5_000_000_300 + (384 + 4096 // 6) * 1024 * 1024
    client.hub.up = False
    r = await client.get("/api/catalog", params={"q": "другое"})
    assert (r.status_code, r.json()["error"]["code"]) == (502, "upstream_error")


async def test_ollama_down(make_client):
    client = await make_client()
    client.server.up = False
    assert (await client.get("/api/models")).json() == {"data": [], "installs": [], "ollama": []}
    assert (await client.get("/api/gpu")).json()["baseline_known"] is True
    await client.post("/api/models", json=BODY)
    [failed] = (await settle(client))["installs"]
    assert failed["error"] == "Ollama недоступна"


async def test_key_required(make_client):
    client = await make_client(api_key="secret")
    for path in ("/api/gpu", "/api/catalog", "/api/models"):
        assert (await client.get(path)).status_code == 401


async def test_restore_on_start(make_client):
    client = await make_client()
    stored = InstalledModel("old", SOURCE, "aigw/old", 4096, None, 1, None)
    await client.models.add(stored)
    # имя, занятое в models.yaml, не подменяет модель из файла
    await client.models.add(InstalledModel("qwen3-14b", SOURCE, "aigw/x", 4096, None, 1, None))
    await client.app.state.installer.restore()
    registry = client.app.state.registry
    assert registry.resolve("old", "chat").model == "aigw/old"
    assert registry.resolve("qwen3-14b", "chat").model == "qwen3:14b"
