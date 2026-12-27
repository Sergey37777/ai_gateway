"""Разбор GGUF и оценка памяти; замеры — nvidia-smi на RTX 5070 Ti, Ollama 0.40.13."""

import pytest

from ai_gateway.gguf import GgufError, parse_metadata
from ai_gateway.memory import MIB, Shape, shape_from_metadata
from tests.fakes import gguf_bytes

GEMMA4 = {
    "general.architecture": "gemma4",
    "gemma4.block_count": 48,
    "gemma4.context_length": 262144,
    "gemma4.embedding_length": 3840,
    "gemma4.attention.head_count": 16,
    "gemma4.attention.head_count_kv": [8, 8, 8, 8, 8, 1] * 8,
    "gemma4.attention.key_length": 512,
    "gemma4.attention.value_length": 512,
    "gemma4.attention.key_length_swa": 256,
    "gemma4.attention.value_length_swa": 256,
    "gemma4.attention.sliding_window": 1024,
    "gemma4.attention.sliding_window_pattern": ([True] * 5 + [False]) * 8,
}
QWEN3_06 = {
    "general.architecture": "qwen3",
    "qwen3.block_count": 28,
    "qwen3.context_length": 40960,
    "qwen3.embedding_length": 1024,
    "qwen3.attention.head_count": 16,
    "qwen3.attention.head_count_kv": 8,
    "qwen3.attention.key_length": 128,
    "qwen3.attention.value_length": 128,
}


@pytest.mark.parametrize(
    ("meta", "weights", "tokens", "measured"),
    [
        (GEMMA4, 8021618941, 4096, 8775),
        (GEMMA4, 8021618941, 32768, 9693),
        (GEMMA4, 8021618941, 131072, 11007),
        (GEMMA4, 8021618941, 262144, 12900),
        (QWEN3_06, 396705472, 24576, 3385),
    ],
)
def test_estimate_covers_measurement(meta, weights, tokens, measured):
    shape = shape_from_metadata(parse_metadata(gguf_bytes(meta)))
    assert shape is not None
    estimate = (weights + shape.context_bytes(tokens) + shape.overhead_bytes) / MIB
    # не меньше замера (фон рабочего стола дышит на ~50 МиБ) и не больше чем на 700 МиБ сверху
    assert measured - 50 <= estimate <= measured + 700


def _qwen35(blocks: int, embedding: int, inner: int) -> dict[str, object]:
    base = {
        "block_count": blocks,
        "context_length": 262144,
        "embedding_length": embedding,
        "attention.head_count": 8,
        "attention.key_length": 256,
        "attention.value_length": 256,
        "ssm.conv_kernel": 4,
        "ssm.state_size": 128,
        "ssm.inner_size": inner,
        "full_attention_interval": 4,
    }
    return {"general.architecture": "q"} | {f"q.{k}": v for k, v in base.items()}


@pytest.mark.parametrize(
    ("meta", "weights", "measured"),
    [
        (
            _qwen35(24, 1024, 2048) | {"q.attention.head_count_kv": 2},
            737504352,
            {8192: 1277, 32768: 1613, 65536: 2253, 131072: 3277, 262144: 5325},
        ),
        (
            _qwen35(32, 2560, 4096) | {"q.attention.head_count_kv": 4},
            3413361504,
            {8192: 4171, 32768: 4987, 65536: 6351, 131072: 8049, 262144: 12273},
        ),
    ],
)
def test_hybrid_estimate_covers_measurement(meta, weights, measured):
    shape = shape_from_metadata(meta)
    assert shape is not None
    for tokens, mib in measured.items():
        estimate = (weights + shape.context_bytes(tokens) + shape.overhead_bytes) / MIB
        assert mib <= estimate <= mib + 1200


def test_contexts_end_with_model_limit():
    shape = shape_from_metadata(QWEN3_06)
    assert shape is not None
    assert shape.contexts() == [4096, 8192, 16384, 32768, 40960]


def test_cut_header_keeps_what_was_read():
    data = gguf_bytes({**QWEN3_06, "tokenizer.ggml.tokens": "x" * 500})
    assert parse_metadata(data[:-100]) == QWEN3_06


def test_known_period_without_pattern_and_unknown_as_full():
    base = {
        "block_count": 24,
        "context_length": 131072,
        "embedding_length": 2880,
        "attention.head_count": 64,
        "attention.head_count_kv": 8,
        "attention.key_length": 64,
        "attention.value_length": 64,
        "attention.sliding_window": 128,
    }

    def shape(arch: str) -> Shape:
        meta = {"general.architecture": arch} | {f"{arch}.{k}": v for k, v in base.items()}
        result = shape_from_metadata(meta)
        assert result is not None
        return result

    known, unknown = shape("gpt-oss"), shape("новая")
    assert sum(layer.window is None for layer in known.layers) == 12
    assert all(layer.window is None for layer in unknown.layers)
    assert unknown.context_bytes(131072) > known.context_bytes(131072)


def test_recurrent_and_shared_layers():
    meta = {
        "general.architecture": "a",
        "a.block_count": 5,
        "a.context_length": 8192,
        "a.embedding_length": 512,
        "a.attention.head_count": 8,
        "a.attention.recurrent_layers": [True, True, False, False, False],
        "a.attention.shared_kv_layers": 1,
        "a.ssm.state_size": 128,
        "a.ssm.conv_kernel": 4,
        "a.ssm.inner_size": 1024,
    }
    shape = shape_from_metadata(meta)
    assert shape is not None
    # два слоя с состоянием, два с кэшем (8 голов × 128 × 2 байта), последний — чужой кэш
    assert shape.context_bytes(1000) == 2 * 132 * 1024 * 4 + (2 * 8 * 128 * 2 + 4608) * 1000


def test_not_enough_data():
    assert shape_from_metadata({}) is None
    assert shape_from_metadata({"general.architecture": "x", "x.block_count": 3}) is None
    with pytest.raises(GgufError):
        parse_metadata(b"<html>")


def test_hybrid_layers_as_list_and_as_interval_agree():
    # одна и та же модель (Qwen3.8) в сборках разных авторов
    base = {
        "block_count": 8,
        "context_length": 262144,
        "embedding_length": 5120,
        "attention.head_count": 24,
        "attention.head_count_kv": 4,
        "attention.key_length": 256,
        "attention.value_length": 256,
        "ssm.state_size": 128,
        "ssm.conv_kernel": 4,
        "ssm.inner_size": 6144,
        "full_attention_interval": 4,
    }
    meta = {"general.architecture": "q"} | {f"q.{k}": v for k, v in base.items()}
    listed = meta | {"q.attention.recurrent_layers": [True, True, True, False] * 2}
    by_interval, by_list = shape_from_metadata(meta), shape_from_metadata(listed)
    assert by_interval is not None
    assert by_interval == by_list
    assert sum(layer.per_token > 0 for layer in by_interval.layers) == 2


def test_looped_layers_count_every_pass():
    base = {f"qwen3.{k}": v for k, v in (("loop.count", 3), ("loop.start", 4), ("loop.end", 8))}
    plain, looped = shape_from_metadata(QWEN3_06), shape_from_metadata(QWEN3_06 | base)
    assert plain is not None
    assert looped is not None
    assert looped.context_bytes(28) == plain.context_bytes(28) * (28 + 2 * 4) // 28
