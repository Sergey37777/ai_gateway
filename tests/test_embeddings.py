"""POST /v1/embeddings и клиент `/api/embed` Ollama (этап 11)."""

import base64
import struct
from typing import Any

import httpx
import pytest

from ai_gateway.backends.ollama_embed import OllamaEmbedder
from ai_gateway.errors import GatewayError
from ai_gateway.registry import EmbeddingSpec
from tests.fakes import FakeOllama

PATH = "/v1/embeddings"


def embedding_spec(**extra: Any) -> EmbeddingSpec:
    data = {"name": "search", "backend": "ollama-embedding", "model": "embeddinggemma"}
    return EmbeddingSpec.model_validate(data | extra)


async def test_vectors_in_input_order(make_client):
    client = await make_client(embedding=True)
    r = await client.post(PATH, json={"model": "search", "input": ["сроки", "кошка"]})
    assert r.status_code == 200
    body = r.json()
    assert (body["object"], body["model"]) == ("list", "search")
    assert [(d["object"], d["index"]) for d in body["data"]] == [("embedding", 0), ("embedding", 1)]
    alone = await client.post(PATH, json={"model": "search", "input": "кошка"})
    assert alone.json()["data"][0]["embedding"] == body["data"][1]["embedding"]
    assert body["data"][0]["embedding"] != body["data"][1]["embedding"]
    assert body["usage"] == {"prompt_tokens": 2, "total_tokens": 2}


async def test_text_is_sent_without_prefixes(make_client):
    client = await make_client(embedding=True)
    await client.post(PATH, json={"model": "search", "input": "сроки"})
    assert client.ollama.embedded == [["сроки"]]


async def test_base64_is_the_same_numbers(make_client):
    client = await make_client(embedding=True)
    body = {"model": "search", "input": "сроки"}
    plain = (await client.post(PATH, json=body)).json()["data"][0]["embedding"]
    packed = await client.post(PATH, json=body | {"encoding_format": "base64"})
    raw = base64.b64decode(packed.json()["data"][0]["embedding"])
    assert list(struct.unpack(f"<{len(raw) // 4}f", raw)) == pytest.approx(plain, abs=1e-6)


@pytest.mark.parametrize(
    ("extra", "param"),
    [
        ({"input": []}, "input"),
        ({"input": ""}, "input"),
        ({"input": ["а", ""]}, "input"),
        ({"input": ["а"] * 257}, "input"),
        ({"input": [1, 2, 3]}, "input"),
        ({"input": "а", "encoding_format": "hex"}, "encoding_format"),
        # промолчать нельзя: клиент ждёт вектор другого размера
        ({"input": "а", "dimensions": 256}, "dimensions"),
    ],
)
async def test_bad_request(make_client, extra, param):
    client = await make_client(embedding=True)
    r = await client.post(PATH, json={"model": "search"} | extra)
    assert (r.status_code, r.json()["error"]["param"]) == (400, param)
    assert client.ollama.embedded == []


async def test_256_strings_are_accepted(make_client):
    client = await make_client(embedding=True)
    r = await client.post(PATH, json={"model": "search", "input": ["а"] * 256})
    assert len(r.json()["data"]) == 256


async def test_chat_model_is_not_supported(make_client):
    client = await make_client(embedding=True)
    r = await client.post(PATH, json={"model": "qwen3-14b", "input": "а"})
    assert (r.status_code, r.json()["error"]["code"]) == (400, "model_not_supported")
    chat = await client.post(
        "/v1/chat/completions",
        json={"model": "search", "messages": [{"role": "user", "content": "а"}]},
    )
    assert (chat.status_code, chat.json()["error"]["code"]) == (400, "model_not_supported")


async def test_model_is_not_pulled(make_client):
    client = await make_client(embedding=True)
    client.ollama.embed_error = httpx.Response(404, json={"error": "model not found"})
    r = await client.post(PATH, json={"model": "search", "input": "а"})
    assert (r.status_code, r.json()["error"]["code"]) == (503, "model_unavailable")
    assert "ollama pull embeddinggemma" in r.json()["error"]["message"]


async def test_body_limit(make_client):
    client = await make_client(embedding=True, max_upload_mb=1)
    r = await client.post(PATH, json={"model": "search", "input": "а" * 3 * 1024 * 1024})
    assert (r.status_code, r.json()["error"]["code"]) == (413, "request_too_large")


async def test_ui_config_does_not_call_it_a_chat_model(make_client):
    client = await make_client(embedding=True)
    models = (await client.get("/ui/config")).json()["models"]
    assert {"id": "search", "kind": "embedding"} in models


@pytest.mark.parametrize(("on_cpu", "options"), [(True, {"num_gpu": 0}), (False, {})])
async def test_device_and_no_silent_truncation(on_cpu, options):
    fake = FakeOllama()
    embedder = OllamaEmbedder("http://ollama", read_timeout=5, transport=fake.transport)
    await embedder.embed(embedding_spec(on_cpu=on_cpu), ["а"])
    await embedder.aclose()
    request = fake.embed_requests[0]
    assert (request["options"], request["truncate"]) == (options, False)


@pytest.mark.parametrize(
    "answer",
    [{"embeddings": []}, {"embeddings": [[]]}, {"embeddings": [["x"]]}, {}],
)
async def test_broken_answer_is_502(answer):
    fake = FakeOllama()
    fake.embed_error = httpx.Response(200, json=answer)
    embedder = OllamaEmbedder("http://ollama", read_timeout=5, transport=fake.transport)
    with pytest.raises(GatewayError) as error:
        await embedder.embed(embedding_spec(), ["а"])
    await embedder.aclose()
    assert (error.value.status_code, error.value.code) == (502, "upstream_error")
