"""Реестр моделей: имя или алиас → спецификация нужного типа, валидация при старте."""

import hashlib
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Annotated, Literal, overload

import yaml
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError

from ai_gateway.errors import GatewayError, diarization_unavailable
from ai_gateway.reasoning import ReasoningEffort


class WhisperSpec(BaseModel):
    """Описание модели распознавания речи (faster-whisper) из реестра."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    backend: Literal["whisper"]
    model: str
    ttl: int = Field(ge=-1)
    max_concurrency: int = Field(default=1, ge=1)
    vad_filter: bool = True


class OllamaSpec(BaseModel):
    """Описание чат-модели Ollama; память и TTL ведёт сама Ollama (`keep_alive`)."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    backend: Literal["ollama"]
    model: str
    # окно, с которым Ollama запускает модель (`OLLAMA_CONTEXT_LENGTH`): шлюз его не задаёт, а
    # сообщает UI — лишнее Ollama отбрасывает молча
    context_length: int = Field(default=16_384, ge=2048)


class CloudSpec(BaseModel):
    """Облачная чат-модель (этап 13): добавляется из UI, в `models.yaml` не описывается."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    model: str
    context_length: int
    # цены нулевые: предел трат к модели не относится
    free: bool = False
    # допустимые уровни рассуждений; None — неизвестны, () — выбирать нечего
    efforts: tuple[ReasoningEffort, ...] | None = None
    default_effort: ReasoningEffort | None = None


class GatewaySpec(BaseModel):
    """Чат-модель стороннего шлюза (этап 14): добавляется из UI, траты не учитываются."""

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    model: str
    context_length: int
    gateway_id: uuid.UUID
    # название шлюза — подпись модели в списках
    provider: str


class DiarizationSpec(BaseModel):
    """Модель разметки спикеров (этап 7): sherpa-onnx — сегментация pyannote + эмбеддинги голоса.

    `segmentation`/`embedding` — имена файлов моделей из релизов k2-fsa/sherpa-onnx; бэкенд
    скачивает их при первой загрузке. `threshold` — порог кластеризации, когда число спикеров
    не задано; 0.9 — лучший для titanet в прототипе 7.0 (у других моделей голоса он свой).
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    backend: Literal["sherpa-onnx"]
    segmentation: str = "sherpa-onnx-pyannote-segmentation-3-0"
    embedding: str = "nemo_en_titanet_large.onnx"
    threshold: float = Field(default=0.9, gt=0.0, lt=2.0)
    num_threads: int = Field(default=4, ge=1)
    ttl: int = Field(ge=-1)
    max_concurrency: int = Field(default=1, ge=1)


class EmbeddingSpec(BaseModel):
    """Модель поиска по смыслу (этап 11): Ollama превращает текст в вектор.

    Приставки размечают вопрос и текст так, как модель видела при обучении; `{title}` в
    `document_prefix` — место подписи источника. `min_score` — близость, ниже которой находка
    считается случайной; подбирается замером и у каждой модели своя.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    name: str
    backend: Literal["ollama-embedding"]
    model: str
    query_prefix: str = ""
    document_prefix: str = ""
    min_score: float = Field(default=0.0, ge=0.0, le=1.0)
    # на процессоре модель поиска не вытесняет чат и Whisper из видеопамяти
    on_cpu: bool = True

    @property
    def index_key(self) -> str:
        """Чьи векторы лежат в индексе: с другой моделью или приставкой их не сравнить."""
        prefix = hashlib.sha256(self.document_prefix.encode()).hexdigest()[:8]
        return f"{self.model}:{prefix}"

    def query_text(self, query: str) -> str:
        return self.query_prefix + query

    def document_text(self, title: str, text: str) -> str:
        """Текст фрагмента с подписью; без `{title}` в приставке подпись — первой строкой."""
        if "{title}" in self.document_prefix:
            return self.document_prefix.replace("{title}", title) + text
        return f"{self.document_prefix}{title}\n{text}"


ConfiguredSpec = WhisperSpec | OllamaSpec | DiarizationSpec | EmbeddingSpec
ChatSpec = OllamaSpec | CloudSpec | GatewaySpec
AnySpec = ConfiguredSpec | CloudSpec | GatewaySpec
# модели, веса которых шлюз грузит сам (ModelManager): Ollama ведёт свою память сама
ManagedSpec = WhisperSpec | DiarizationSpec

ModelSpec = Annotated[ConfiguredSpec, Field(discriminator="backend")]
_SPEC_ADAPTER: TypeAdapter[ConfiguredSpec] = TypeAdapter(ModelSpec)

ModelKind = Literal["transcription", "chat", "diarization", "embedding"]
# бэкенды моделей, которые грузит шлюз (им нужен TTL по умолчанию)
_MANAGED_BACKENDS = frozenset({"whisper", "sherpa-onnx"})


def spec_kind(spec: AnySpec) -> ModelKind:
    """Тип модели: whisper — речь, ollama и облако — чат, sherpa-onnx — разметка спикеров,
    ollama-embedding — поиск."""
    if isinstance(spec, WhisperSpec):
        return "transcription"
    if isinstance(spec, DiarizationSpec):
        return "diarization"
    if isinstance(spec, EmbeddingSpec):
        return "embedding"
    return "chat"


class RegistryError(ValueError):
    """Ошибка конфигурации реестра моделей."""


class ModelRegistry:
    """Модели и алиасы из `models.yaml`; чат-модели, установленные из UI, добавляются на ходу."""

    def __init__(
        self,
        specs: Mapping[str, AnySpec],
        aliases: Mapping[str, str],
        default_transcription: str,
        default_diarization: str | None = None,
        default_embedding: str | None = None,
    ) -> None:
        self._specs = dict(specs)
        self._installed: set[str] = set()
        self._aliases = dict(aliases)
        self._default_transcription = default_transcription
        self._default_diarization = default_diarization
        self._default_embedding = default_embedding

    def add_chat(self, spec: ChatSpec) -> None:
        """Добавляет или заменяет установленную из UI модель; занятое имя — `ValueError`."""
        if spec.name in self._aliases or (
            spec.name in self._specs and spec.name not in self._installed
        ):
            raise ValueError(f"Имя {spec.name} уже занято моделью из models.yaml")
        self._specs[spec.name] = spec
        self._installed.add(spec.name)

    def remove_chat(self, name: str) -> None:
        """Убирает установленную из UI модель; модели из `models.yaml` не трогает."""
        if name in self._installed:
            self._installed.discard(name)
            del self._specs[name]

    def has(self, name: str) -> bool:
        """Занято ли имя моделью или алиасом."""
        return name in self._specs or name in self._aliases

    @classmethod
    def from_dict(cls, data: Mapping[str, object], *, default_ttl: int) -> "ModelRegistry":
        """Строит реестр из словаря (содержимое `models.yaml`); ошибки → `RegistryError`."""
        models = data.get("models")
        if not isinstance(models, Mapping) or not models:
            raise RegistryError("В реестре нет моделей: секция 'models' пуста или отсутствует")

        specs: dict[str, AnySpec] = {}
        for name, raw in models.items():
            if not isinstance(raw, Mapping):
                raise RegistryError(f"Модель {name}: описание должно быть словарём")
            try:
                # TTL по умолчанию относится только к моделям, которые шлюз сам грузит в VRAM
                managed = raw.get("backend") in _MANAGED_BACKENDS
                defaults = {"ttl": default_ttl} if managed else {}
                specs[str(name)] = _SPEC_ADAPTER.validate_python(
                    {**defaults, **raw, "name": str(name)}
                )
            except ValidationError as exc:
                raise RegistryError(f"Модель {name}: некорректная конфигурация: {exc}") from exc

        raw_aliases = data.get("aliases") or {}
        if not isinstance(raw_aliases, Mapping):
            raise RegistryError("Секция 'aliases' должна быть словарём")
        aliases = {str(k): str(v) for k, v in raw_aliases.items()}
        for alias, target in aliases.items():
            if alias in specs:
                raise RegistryError(f"Алиас {alias} совпадает с именем модели")
            if target not in specs:
                raise RegistryError(f"Алиас {alias} ссылается на неизвестную модель {target}")

        default = data.get("default_transcription")
        if not isinstance(default, str) or not default:
            raise RegistryError("Не задана модель по умолчанию 'default_transcription'")
        default = aliases.get(default, default)
        if default not in specs:
            raise RegistryError(f"default_transcription ссылается на неизвестную модель {default}")
        if not isinstance(specs[default], WhisperSpec):
            raise RegistryError(
                f"default_transcription ссылается на модель {default}, которая не распознаёт речь"
            )

        diarization = data.get("default_diarization")
        if diarization is not None:
            if not isinstance(diarization, str) or not diarization:
                raise RegistryError("default_diarization должен быть именем модели")
            diarization = aliases.get(diarization, diarization)
            if not isinstance(specs.get(diarization), DiarizationSpec):
                raise RegistryError(
                    f"default_diarization ссылается на {diarization}, а это не модель разметки"
                )

        embedding = data.get("default_embedding")
        if embedding is not None:
            if not isinstance(embedding, str) or not embedding:
                raise RegistryError("default_embedding должен быть именем модели")
            embedding = aliases.get(embedding, embedding)
            if not isinstance(specs.get(embedding), EmbeddingSpec):
                raise RegistryError(
                    f"default_embedding ссылается на {embedding}, а это не модель поиска"
                )

        return cls(specs, aliases, default, diarization, embedding)

    @classmethod
    def from_file(cls, path: Path, *, default_ttl: int) -> "ModelRegistry":
        """Читает реестр из YAML-файла."""
        try:
            data = yaml.safe_load(path.read_text(encoding="utf-8"))
        except (OSError, yaml.YAMLError) as exc:
            raise RegistryError(f"Не удалось прочитать реестр моделей {path}: {exc}") from exc
        if not isinstance(data, Mapping):
            raise RegistryError(f"Реестр моделей {path} должен быть YAML-словарём")
        return cls.from_dict(data, default_ttl=default_ttl)

    @property
    def default_transcription(self) -> str:
        """Имя модели распознавания по умолчанию."""
        return self._default_transcription

    @property
    def default_diarization(self) -> str | None:
        """Модель разметки спикеров по умолчанию; `None` — разметка не настроена."""
        return self._default_diarization

    @property
    def default_embedding(self) -> str | None:
        """Модель поиска по смыслу; `None` — поиск работает только по словам."""
        return self._default_embedding

    @overload
    def resolve(self, name: str | None, kind: Literal["transcription"]) -> WhisperSpec: ...

    @overload
    def resolve(self, name: str | None, kind: Literal["chat"]) -> ChatSpec: ...

    @overload
    def resolve(self, name: str | None, kind: Literal["diarization"]) -> DiarizationSpec: ...

    @overload
    def resolve(self, name: str | None, kind: Literal["embedding"]) -> EmbeddingSpec: ...

    def resolve(self, name: str | None, kind: ModelKind) -> AnySpec:
        """Имя или алиас → спецификация нужного типа.

        Пустое имя: для распознавания — модель по умолчанию, для чата и поиска — 400.
        Неизвестное имя → 404, модель другого типа → 400 `model_not_supported`.
        """
        if not name and kind in ("chat", "embedding"):
            raise GatewayError(400, "invalid_request_error", "Не указана модель", param="model")
        if not name and kind == "diarization" and self._default_diarization is None:
            raise diarization_unavailable()
        default = self._default_diarization if kind == "diarization" else None
        key = name or default or self._default_transcription
        key = self._aliases.get(key, key)
        spec = self._specs.get(key)
        if spec is None:
            raise GatewayError(404, "model_not_found", f"Модель '{name}' не найдена", param="model")
        if spec_kind(spec) != kind:
            raise GatewayError(
                400,
                "model_not_supported",
                f"Модель '{name}' не поддерживается этим эндпоинтом",
                param="model",
            )
        return spec

    def specs(self) -> list[AnySpec]:
        """Все модели реестра (без алиасов)."""
        return list(self._specs.values())

    def managed_specs(self) -> list[ManagedSpec]:
        """Модели, веса которых держит в памяти `ModelManager`: распознавание и разметка."""
        return [s for s in self._specs.values() if isinstance(s, WhisperSpec | DiarizationSpec)]

    def whisper_specs(self) -> list[WhisperSpec]:
        """Только модели распознавания речи — их держит в VRAM `ModelManager`."""
        return [s for s in self._specs.values() if isinstance(s, WhisperSpec)]

    def model_ids(self) -> list[str]:
        """Имена моделей и алиасов, отсортированные."""
        return sorted([*self._specs, *self._aliases])
