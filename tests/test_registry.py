import copy
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import yaml

from ai_gateway.errors import GatewayError, model_unavailable
from ai_gateway.registry import ModelRegistry, OllamaSpec, RegistryError, spec_kind

DATA: dict[str, Any] = {
    "default_transcription": "whisper-large-v3-turbo",
    "aliases": {"whisper-1": "whisper-large-v3-turbo", "gpt-4o-mini": "qwen3-14b"},
    "models": {
        "qwen3-14b": {"backend": "ollama", "model": "qwen3:14b"},
        "whisper-large-v3": {
            "backend": "whisper",
            "model": "large-v3",
            "ttl": 600,
            "max_concurrency": 1,
            "vad_filter": True,
        },
        "whisper-large-v3-turbo": {"backend": "whisper", "model": "large-v3-turbo"},
    },
}

REPO_ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def registry() -> ModelRegistry:
    return ModelRegistry.from_dict(copy.deepcopy(DATA), default_ttl=600)


def test_resolve_by_name(registry):
    assert registry.resolve("whisper-large-v3", "transcription").model == "large-v3"


def test_resolve_alias(registry):
    assert registry.resolve("whisper-1", "transcription").name == "whisper-large-v3-turbo"


@pytest.mark.parametrize("name", [None, ""])
def test_resolve_default(registry, name):
    assert registry.resolve(name, "transcription").name == "whisper-large-v3-turbo"
    assert registry.default_transcription == "whisper-large-v3-turbo"


def test_spec_defaults(registry):
    spec = registry.resolve("whisper-large-v3-turbo", "transcription")
    assert (spec.max_concurrency, spec.vad_filter, spec.backend) == (1, True, "whisper")


def test_default_ttl_applied():
    r = ModelRegistry.from_dict(copy.deepcopy(DATA), default_ttl=42)
    assert r.resolve("whisper-large-v3-turbo", "transcription").ttl == 42
    assert r.resolve("whisper-large-v3", "transcription").ttl == 600


def test_unknown_model(registry):
    with pytest.raises(GatewayError) as e:
        registry.resolve("nope", "transcription")
    assert (e.value.status_code, e.value.code, e.value.param) == (404, "model_not_found", "model")


def test_model_ids(registry):
    assert registry.model_ids() == [
        "gpt-4o-mini",
        "qwen3-14b",
        "whisper-1",
        "whisper-large-v3",
        "whisper-large-v3-turbo",
    ]


def test_specs(registry):
    assert [s.name for s in registry.specs()] == [
        "qwen3-14b",
        "whisper-large-v3",
        "whisper-large-v3-turbo",
    ]


def test_whisper_specs_only_whisper(registry):
    assert [s.name for s in registry.whisper_specs()] == [
        "whisper-large-v3",
        "whisper-large-v3-turbo",
    ]


def test_ollama_spec_parsed(registry):
    assert registry.resolve("qwen3-14b", "chat") == OllamaSpec(
        name="qwen3-14b", backend="ollama", model="qwen3:14b"
    )


def test_chat_alias(registry):
    assert registry.resolve("gpt-4o-mini", "chat").name == "qwen3-14b"


@pytest.mark.parametrize("name", ["", None])
def test_chat_empty_model_400(registry, name):
    with pytest.raises(GatewayError) as e:
        registry.resolve(name, "chat")
    assert (e.value.status_code, e.value.code, e.value.param) == (
        400,
        "invalid_request_error",
        "model",
    )


@pytest.mark.parametrize(("name", "kind"), [("qwen3-14b", "transcription"), ("whisper-1", "chat")])
def test_wrong_kind_400(registry, name, kind):
    with pytest.raises(GatewayError) as e:
        registry.resolve(name, kind)
    assert (e.value.status_code, e.value.code, e.value.param) == (
        400,
        "model_not_supported",
        "model",
    )


def test_default_ttl_not_applied_to_ollama(registry):
    spec = registry.resolve("qwen3-14b", "chat")
    assert not hasattr(spec, "ttl")


def _alias_to_missing(d):
    d["aliases"]["whisper-1"] = "ghost"


def _default_to_missing(d):
    d["default_transcription"] = "ghost"


def _ttl_minus_2(d):
    d["models"]["whisper-large-v3"]["ttl"] = -2


def _max_concurrency_0(d):
    d["models"]["whisper-large-v3"]["max_concurrency"] = 0


def _unknown_backend(d):
    d["models"]["whisper-large-v3"]["backend"] = "tensorflow"


def _ollama_with_vad(d):
    d["models"]["qwen3-14b"]["vad_filter"] = True


def _ollama_with_ttl(d):
    d["models"]["qwen3-14b"]["ttl"] = 60


def _llama_backend(d):
    d["models"]["qwen3-14b"]["backend"] = "llama"


def _default_is_ollama(d):
    d["default_transcription"] = "gpt-4o-mini"


def _no_models(d):
    d["models"] = {}


@pytest.mark.parametrize(
    ("mutate", "match"),
    [
        (_alias_to_missing, "ghost"),
        (_default_to_missing, "ghost"),
        (_ttl_minus_2, "whisper-large-v3"),
        (_max_concurrency_0, "whisper-large-v3"),
        (_unknown_backend, "whisper-large-v3"),
        (_no_models, "models"),
        (_ollama_with_vad, "qwen3-14b"),
        (_ollama_with_ttl, "qwen3-14b"),
        (_llama_backend, "qwen3-14b"),
        (_default_is_ollama, "default_transcription"),
    ],
)
def test_invalid_config(mutate: Callable[[dict[str, Any]], None], match: str) -> None:
    data = copy.deepcopy(DATA)
    mutate(data)
    with pytest.raises(RegistryError, match=match):
        ModelRegistry.from_dict(data, default_ttl=600)


def test_from_file(tmp_path):
    path = tmp_path / "models.yaml"
    path.write_text(yaml.safe_dump(DATA))
    r = ModelRegistry.from_file(path, default_ttl=600)
    assert r.specs() == ModelRegistry.from_dict(copy.deepcopy(DATA), default_ttl=600).specs()
    assert r.model_ids() == [
        "gpt-4o-mini",
        "qwen3-14b",
        "whisper-1",
        "whisper-large-v3",
        "whisper-large-v3-turbo",
    ]


def test_from_file_not_a_mapping(tmp_path):
    path = tmp_path / "models.yaml"
    path.write_text("- just\n- a list\n")
    with pytest.raises(RegistryError):
        ModelRegistry.from_file(path, default_ttl=600)


def test_repo_model_files_are_valid():
    prod = ModelRegistry.from_file(REPO_ROOT / "models.yaml", default_ttl=600)
    dev = ModelRegistry.from_file(REPO_ROOT / "models.dev.yaml", default_ttl=600)
    assert prod.resolve("whisper-1", "transcription").name == "whisper-large-v3-turbo"
    assert dev.resolve("whisper-1", "transcription").name == "whisper-base"


def test_gateway_error_body():
    e = model_unavailable("OOM")
    assert e.status_code == 503
    assert e.headers == {"Retry-After": "30"}
    assert e.to_body() == {
        "error": {
            "message": "OOM",
            "type": "server_error",
            "param": None,
            "code": "model_unavailable",
        }
    }


@pytest.mark.parametrize(
    ("status", "error_type"),
    [(401, "authentication_error"), (400, "invalid_request_error"), (500, "server_error")],
)
def test_gateway_error_type(status, error_type):
    assert GatewayError(status, "c", "m").error_type == error_type


def test_spec_kind(registry):
    assert spec_kind(registry.resolve("whisper-large-v3", "transcription")) == "transcription"
    assert spec_kind(registry.resolve("qwen3-14b", "chat")) == "chat"


def _with_embedding(**extra: Any) -> dict[str, Any]:
    data = copy.deepcopy(DATA)
    data["models"]["search"] = {"backend": "ollama-embedding", "model": "embeddinggemma"} | extra
    data["default_embedding"] = "search"
    return data


def test_embedding_spec_parsed():
    registry = ModelRegistry.from_dict(_with_embedding(min_score=0.3), default_ttl=600)
    spec = registry.resolve("search", "embedding")
    assert (spec.model, spec.on_cpu, spec.min_score) == ("embeddinggemma", True, 0.3)
    assert spec_kind(spec) == "embedding"
    assert registry.default_embedding == "search"


def test_embedding_is_optional(registry):
    assert registry.default_embedding is None


@pytest.mark.parametrize("target", ["qwen3-14b", "ghost", 5])
def test_default_embedding_must_be_an_embedding_model(target):
    data = _with_embedding() | {"default_embedding": target}
    with pytest.raises(RegistryError, match="default_embedding"):
        ModelRegistry.from_dict(data, default_ttl=600)


@pytest.mark.parametrize("score", [-0.1, 1.1])
def test_min_score_range(score):
    with pytest.raises(RegistryError, match="search"):
        ModelRegistry.from_dict(_with_embedding(min_score=score), default_ttl=600)


def test_embedding_texts():
    data = _with_embedding(query_prefix="query: ", document_prefix="title: {title} | text: ")
    spec = ModelRegistry.from_dict(data, default_ttl=600).resolve("search", "embedding")
    assert spec.query_text("сроки {title}") == "query: сроки {title}"
    assert spec.document_text("План {text}", "март") == "title: План {text} | text: март"


def test_embedding_texts_without_title_placeholder():
    spec = ModelRegistry.from_dict(_with_embedding(), default_ttl=600).resolve(
        "search", "embedding"
    )
    assert spec.query_text("сроки") == "сроки"
    assert spec.document_text("План", "март") == "План\nмарт"


def test_repo_models_have_search():
    prod = ModelRegistry.from_file(REPO_ROOT / "models.yaml", default_ttl=600)
    spec = prod.resolve(prod.default_embedding, "embedding")
    assert (spec.model, spec.min_score, spec.on_cpu) == ("embeddinggemma", 0.3, True)


def test_index_key_follows_model_and_document_prefix():
    """Другая модель или приставка текста — другие векторы; порог и приставка вопроса — нет."""

    def key(**extra: Any) -> str:
        registry = ModelRegistry.from_dict(_with_embedding(**extra), default_ttl=600)
        return registry.resolve("search", "embedding").index_key

    assert key() == key(min_score=0.4, query_prefix="q: ")
    assert len({key(), key(model="bge-m3"), key(document_prefix="passage: ")}) == 3
