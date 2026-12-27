"""Оценка видеопамяти чат-модели по метаданным GGUF (этап 12).

Оценка нарочно с запасом: незнакомое устройство внимания считается полным. Сверено с замерами
`nvidia-smi` на Ollama 0.40.13 (`tests/test_memory.py`).
"""

from collections.abc import Mapping
from dataclasses import dataclass

MIB = 1024 * 1024
# Ollama хранит KV-кэш в f16, если не задан OLLAMA_KV_CACHE_TYPE
_KV_BYTES = 2
# запас на токен у гибридов: Qwen3.5-0.8B занимает сверх кэша ~4,4 КиБ на токен, 4B — почти ничего;
# причина неизвестна, поэтому берётся худший случай
_HYBRID_EXTRA = 4608
# llama.cpp держит в скользящем окне ещё и текущую порцию токенов
_SWA_EXTRA = 512
_CONTEXTS = (4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576)
# шаг слоёв с полным вниманием у архитектур, которые не пишут его в файл
_SWA_PERIOD: Mapping[str, int] = {"gemma2": 2, "gemma3": 6, "gpt-oss": 2}


@dataclass(frozen=True, slots=True)
class Layer:
    """Память KV-кэша слоя: байты на токен, предел токенов (окно) и постоянная часть."""

    per_token: int
    window: int | None = None
    fixed: int = 0


@dataclass(frozen=True, slots=True)
class Shape:
    """То, от чего зависит память модели сверх весов."""

    architecture: str
    context_length: int
    embedding_length: int
    layers: tuple[Layer, ...]

    def context_bytes(self, tokens: int) -> int:
        """KV-кэш и состояния слоёв при окне `tokens`."""
        hybrid = any(layer.fixed for layer in self.layers)
        return (tokens * _HYBRID_EXTRA if hybrid else 0) + sum(
            layer.fixed
            + layer.per_token
            * (tokens if layer.window is None else min(tokens, layer.window + _SWA_EXTRA))
            for layer in self.layers
        )

    @property
    def overhead_bytes(self) -> int:
        """Буферы вычислений и контекст CUDA."""
        return (384 + self.embedding_length // 6) * MIB

    def contexts(self) -> list[int]:
        """Окна, которые имеет смысл предлагать: степени двойки и предел модели."""
        limit = self.context_length
        return [*(c for c in _CONTEXTS if c < limit), limit]


def _int(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return int(value)


def _at(value: object, index: int) -> int | None:
    """Значение слоя: одно на всю модель или массив по слоям."""
    if isinstance(value, list):
        return _int(value[index]) if index < len(value) else None
    return _int(value)


def _flag(value: object, index: int) -> bool | None:
    if isinstance(value, list) and index < len(value):
        return bool(value[index])
    return None


def shape_from_metadata(meta: Mapping[str, object]) -> Shape | None:
    """Метаданные GGUF (или `model_info` Ollama) → форма модели; `None` — данных не хватает."""
    arch = meta.get("general.architecture")
    if not isinstance(arch, str):
        return None

    def get(key: str) -> object:
        return meta.get(f"{arch}.{key}")

    blocks, limit = _int(get("block_count")), _int(get("context_length"))
    embedding, heads = _int(get("embedding_length")), get("attention.head_count")
    if not blocks or not limit or not embedding:
        return None
    window = _int(get("attention.sliding_window"))
    pattern = get("attention.sliding_window_pattern")
    period = _int(pattern) or _SWA_PERIOD.get(arch)
    recurrent = get("attention.recurrent_layers")
    # гибриды пишут рекуррентные слои списком или только шагом слоёв с полным вниманием
    interval = _int(get("full_attention_interval")) if get("ssm.state_size") else None
    # слои цикла проходятся несколько раз, и у каждого прохода свой кэш
    loops = max(_int(get("loop.count")) or 1, 1)
    looped = range(_int(get("loop.start")) or 0, _int(get("loop.end")) or 0)
    # последние слои могут читать чужой кэш и своего не держать
    own = blocks - (_int(get("attention.shared_kv_layers")) or 0)
    state = ((_int(get("ssm.state_size")) or 0) + (_int(get("ssm.conv_kernel")) or 0)) * (
        _int(get("ssm.inner_size")) or 0
    )

    layers: list[Layer] = []
    for index in range(max(own, 0)):
        hybrid = _flag(recurrent, index)
        if hybrid is None:
            hybrid = bool(interval) and (index + 1) % (interval or 1) != 0
        if hybrid:
            layers.append(Layer(per_token=0, fixed=state * 4))
            continue
        head_count = _at(heads, index) or 0
        kv_heads = _at(get("attention.head_count_kv"), index)
        kv_heads = head_count if kv_heads is None else kv_heads
        default = embedding // head_count if head_count else 0
        sliding = _flag(pattern, index)
        if sliding is None:
            sliding = period is not None and (index + 1) % period != 0
        sliding = sliding and bool(window)
        key = _at(get("attention.key_length"), index) or default
        value = _at(get("attention.value_length"), index) or default
        if sliding:
            key = _int(get("attention.key_length_swa")) or key
            value = _int(get("attention.value_length_swa")) or value
        layers.append(
            Layer(
                per_token=kv_heads * (key + value) * _KV_BYTES * (loops if index in looped else 1),
                window=window if sliding else None,
            )
        )
    if not any(layer.per_token or layer.fixed for layer in layers):
        return None
    return Shape(arch, limit, embedding, tuple(layers))
