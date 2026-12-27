"""Каталог моделей для Ollama: Hugging Face и реестр Ollama (этап 12).

Наружу уходят только поисковая строка и имя модели. Устройство модели читается из начала
GGUF-файла (запрос с `Range`), веса до установки не скачиваются.
"""

import asyncio
import re
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace

import httpx
from loguru import logger

from ai_gateway.errors import GatewayError
from ai_gateway.gguf import GgufError, parse_metadata
from ai_gateway.memory import Shape, shape_from_metadata

HF_URL = "https://huggingface.co"
OLLAMA_REGISTRY_URL = "https://registry.ollama.ai"
# издатели аккуратных GGUF: каталог по умолчанию, чтобы не тонуть в любительских сборках
PUBLISHERS = ("unsloth", "ggml-org", "bartowski", "lmstudio-community", "Qwen")
RESULT_LIMIT = 40

_CHAT_TASKS = frozenset({"text-generation", "image-text-to-text", "any-to-any", None})
# GGUF без задачи на странице, которые точно не чат: эмбеддинги, картинки, речь
_NOT_CHAT = re.compile(r"bert|embed|clip|flux|wan|t5|whisper|sd[0-9x]|image|video|tts|rerank", re.I)
_HEADER_BYTES = 256 * 1024
_HEADER_BYTES_MORE = 4 * 1024 * 1024
_CACHE_LIMIT = 500
_SEARCH_TTL, _MODEL_TTL = 600.0, 3600.0

_PART = r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}"
_HF = re.compile(rf"(?:https?://)?(?:www\.)?(?:hf\.co|huggingface\.co)/({_PART})/({_PART})(.*)")
_OLLAMA = re.compile(rf"(?:https?://)?(?:www\.)?(?:ollama\.com/)?(?:library/)?({_PART}/)?({_PART})")
_TAG = re.compile(_PART)
_QUANT = re.compile(
    r"(?:^|[-_.])((?:UD-)?(?:I?Q\d+(?:_[A-Z0-9]+)*|TQ\d+(?:_\d+)*|BF16|F16|F32))$", re.I
)
# проектор картинок, данные квантования и черновые модели для ускорения — не сами веса
_NOT_WEIGHTS = re.compile(r"mmproj|imatrix|(?:^|[-_.])(?:mtp|dflash|draft|eagle\d?)[-_.]", re.I)
# предельное сжатие (троичные веса, IQ1) — от ~1,3 бита на параметр
_MIN_BYTES_PER_PARAMETER = 0.9 / 8
_SHARD = re.compile(r"-\d{5}-of-\d{5}$")


def source_not_found(source: str) -> GatewayError:
    return GatewayError(404, "model_not_found", f"Модель '{source}' не найдена", param="source")


def _invalid_source() -> GatewayError:
    return GatewayError(
        400,
        "invalid_request_error",
        "Укажите ссылку Hugging Face (hf.co/автор/репозиторий) или имя модели Ollama (gemma4:12b)",
        param="source",
    )


@dataclass(frozen=True, slots=True)
class Source:
    """Откуда брать модель; `owner=None` — библиотека Ollama."""

    huggingface: bool
    owner: str | None
    name: str
    tag: str | None

    def __str__(self) -> str:
        path = self.name if self.owner is None else f"{self.owner}/{self.name}"
        base = f"hf.co/{path}" if self.huggingface else path
        return base if self.tag is None else f"{base}:{self.tag}"


def parse_source(text: str) -> Source:
    """Имя или ссылка → источник; чужие адреса и лишние символы — 400."""
    value = text.strip().rstrip("/")
    if match := _HF.fullmatch(value):
        owner, name, rest = match.groups()
        # из браузера копируют и `/tree/main`; тег — только после двоеточия
        tag = rest[1:] if rest.startswith(":") else None
        if tag is None and rest and not rest.startswith(("/tree", "/blob", "?")):
            raise _invalid_source()
        if tag is not None and not _TAG.fullmatch(tag):
            raise _invalid_source()
        return Source(True, owner, name, tag)
    scheme, found, rest = value.partition("://")
    head, _, tag_text = (rest if found else scheme).partition(":")
    match = _OLLAMA.fullmatch(f"{scheme}://{head}" if found else head)
    if match is None or (tag_text and not _TAG.fullmatch(tag_text)):
        raise _invalid_source()
    owner = match.group(1)
    if owner is not None and "." in owner:
        raise _invalid_source()  # чужой хост
    return Source(False, owner.rstrip("/") if owner else None, match.group(2), tag_text or None)


@dataclass(frozen=True, slots=True)
class CatalogItem:
    source: str
    title: str
    downloads: int
    likes: int
    parameters: int | None
    architecture: str | None
    context_length: int | None
    gated: bool
    created_at: str | None


@dataclass(frozen=True, slots=True)
class Variant:
    """Один файл весов; `size` — сколько скачать (с проектором картинок)."""

    source: str
    tag: str
    size: int


@dataclass(frozen=True, slots=True)
class ModelInfo:
    source: str
    parameters: int | None
    vision: bool
    shape: Shape | None
    variants: tuple[Variant, ...]
    # есть только файлы, разбитые на части: Ollama их не ставит
    sharded: bool = False


@dataclass(frozen=True, slots=True)
class HfFiles:
    """Файлы варианта с Hugging Face: `(digest, size)` весов и проектора, параметры запуска."""

    blobs: tuple[tuple[str, int], ...]
    params: dict[str, object]


def _int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _dicts(value: object) -> list[dict[str, object]]:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def _catalog_item(raw: Mapping[str, object]) -> CatalogItem | None:
    repo, gguf = raw.get("id"), raw.get("gguf")
    if not isinstance(repo, str) or not isinstance(gguf, dict):
        return None
    arch = gguf.get("architecture")
    task = raw.get("pipeline_tag")
    if not isinstance(arch, str) or not (task is None or isinstance(task, str)):
        return None
    if (
        task not in _CHAT_TASKS
        or _NOT_CHAT.search(arch)
        or (task is None and _NOT_CHAT.search(repo))
    ):
        return None
    created = raw.get("createdAt")
    return CatalogItem(
        source=f"hf.co/{repo}",
        title=repo,
        downloads=_int(raw.get("downloads")) or 0,
        likes=_int(raw.get("likes")) or 0,
        parameters=_int(gguf.get("total")),
        architecture=arch,
        context_length=_int(gguf.get("context_length")),
        gated=raw.get("gated") not in (False, None),
        created_at=created if isinstance(created, str) else None,
    )


def quant_tag(path: str) -> str | None:
    """Квантование из имени файла (`Qwen3-8B-Q4_K_M.gguf` → `Q4_K_M`)."""
    match = _QUANT.search(path.rsplit("/", 1)[-1].removesuffix(".gguf"))
    return match.group(1) if match else None


def _split_files(
    files: list[tuple[str, int]], parameters: int | None
) -> tuple[list[tuple[str, int]], int]:
    """Веса, которые умеет ставить Ollama, и размер проектора картинок (0 — нет)."""
    projectors = {quant_tag(p) or p: s for p, s in files if "mmproj" in p.lower()}
    # Hugging Face отдаёт Ollama один проектор — F16; нет его — считаем по самому большому
    projector = projectors.get("F16") or max(projectors.values(), default=0)
    smallest = (parameters or 0) * _MIN_BYTES_PER_PARAMETER
    weights = [
        (p, s)
        for p, s in files
        # подкаталоги — черновые модели и части больших файлов
        if "/" not in p
        and not _NOT_WEIGHTS.search(p)
        # черновик с незнакомым именем выдаёт размер: таких маленьких весов не бывает
        and s >= smallest
        # разбитые на части файлы Ollama не ставит
        and not _SHARD.search(p.removesuffix(".gguf"))
    ]
    return weights, projector


class ModelHub:
    """Поиск моделей и чтение их устройства; ответы кэшируются в памяти."""

    def __init__(
        self,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0), follow_redirects=True, transport=transport
        )
        self._clock = clock
        self._cache: dict[str, tuple[float, object]] = {}
        # Hugging Face без токена даёт 500 запросов за 5 минут: не частить
        self._slots = asyncio.Semaphore(6)

    async def aclose(self) -> None:
        await self._client.aclose()

    # --- запросы ---------------------------------------------------------------------------

    async def _get(self, url: str, params: list[tuple[str, str]] | None = None) -> httpx.Response:
        async with self._slots:
            try:
                response = await self._client.get(
                    url, params=httpx.QueryParams(tuple(params or ()))
                )
            except httpx.HTTPError as error:
                raise _unreachable(url) from error
        if response.status_code in (401, 403, 404):
            raise source_not_found(url.split("/v2/")[-1].split("/api/models/")[-1])
        if response.status_code == 429:
            raise GatewayError(
                503,
                "upstream_error",
                "Каталог просит подождать: слишком много запросов",
                headers={"Retry-After": "60"},
            )
        if response.status_code != 200:
            logger.warning("Каталог моделей: {} → {}", url, response.status_code)
            raise _unreachable(url)
        return response

    async def _json(self, url: str, params: list[tuple[str, str]] | None = None) -> object:
        try:
            result: object = (await self._get(url, params)).json()
        except ValueError as error:
            raise _unreachable(url) from error
        return result

    async def _head_of_file(self, url: str, size: int) -> bytes:
        """Первые `size` байт файла, даже если сервер не понял `Range`."""
        data = bytearray()
        async with self._slots:
            try:
                async with self._client.stream(
                    "GET", url, headers={"Range": f"bytes=0-{size - 1}"}
                ) as response:
                    if response.status_code not in (200, 206):
                        raise source_not_found(url)
                    async for chunk in response.aiter_bytes():
                        data += chunk
                        if len(data) >= size:
                            break
            except httpx.HTTPError as error:
                raise _unreachable(url) from error
        return bytes(data[:size])

    async def _shape(self, url: str) -> Shape | None:
        for size in (_HEADER_BYTES, _HEADER_BYTES_MORE):
            try:
                shape = shape_from_metadata(parse_metadata(await self._head_of_file(url, size)))
            except GgufError as error:
                logger.warning("Заголовок GGUF {}: {}", url, error)
                return None
            if shape is not None:
                return shape
        return None

    def _cached(self, key: str, ttl: float) -> object | None:
        hit = self._cache.get(key)
        return hit[1] if hit is not None and self._clock() - hit[0] < ttl else None

    def _store(self, key: str, value: object) -> None:
        if len(self._cache) >= _CACHE_LIMIT:
            self._cache.pop(next(iter(self._cache)))
        self._cache[key] = (self._clock(), value)

    # --- каталог ---------------------------------------------------------------------------

    async def search(self, query: str, *, everyone: bool = False) -> list[CatalogItem]:
        """Чат-модели по убыванию загрузок; `everyone` — весь Hugging Face, а не `PUBLISHERS`."""
        key = f"search|{everyone}|{query}"
        cached = self._cached(key, _SEARCH_TTL)
        if isinstance(cached, list):
            return cached
        fields = ("gguf", "downloads", "likes", "pipeline_tag", "createdAt", "gated")
        base = [("filter", "gguf"), ("sort", "downloads"), ("limit", str(RESULT_LIMIT * 2))]
        base += [("expand[]", f) for f in fields]
        if query:
            base.append(("search", query))
        authors: tuple[str | None, ...] = (None,) if everyone else PUBLISHERS
        pages = await asyncio.gather(
            *(
                self._json(f"{HF_URL}/api/models", [*base, *([("author", a)] if a else [])])
                for a in authors
            )
        )
        items = [i for page in pages for raw in _dicts(page) if (i := _catalog_item(raw))]
        items.sort(key=lambda i: i.downloads, reverse=True)
        items = items[:RESULT_LIMIT]
        self._store(key, items)
        return items

    async def inspect(self, source: Source) -> ModelInfo:
        """Варианты и устройство модели; для Hugging Face тег не нужен."""
        target = replace(source, tag=None) if source.huggingface else source
        key = f"model|{target}"
        cached = self._cached(key, _MODEL_TTL)
        if isinstance(cached, ModelInfo):
            return cached
        info = await (
            self._inspect_hf(target) if source.huggingface else self._inspect_ollama(target)
        )
        self._store(key, info)
        return info

    async def _inspect_hf(self, source: Source) -> ModelInfo:
        repo = f"{source.owner}/{source.name}"
        tree, meta = await asyncio.gather(
            self._json(f"{HF_URL}/api/models/{repo}/tree/main", [("recursive", "true")]),
            self._json(f"{HF_URL}/api/models/{repo}", [("expand[]", "gguf")]),
        )
        files = [
            (path, size)
            for raw in _dicts(tree)
            if isinstance(path := raw.get("path"), str)
            and path.lower().endswith(".gguf")
            and (size := _int(raw.get("size"))) is not None
        ]
        gguf = meta.get("gguf") if isinstance(meta, dict) else None
        parameters = _int(gguf.get("total")) if isinstance(gguf, dict) else None
        weights, projector = _split_files(files, parameters)
        tagged: dict[str, tuple[str, int]] = {}
        for path, size in weights:
            if (tag := quant_tag(path)) is not None:
                tagged.setdefault(tag, (path, size))
        variants = [
            Variant(str(replace(source, tag=tag)), tag, size + projector)
            for tag, (_, size) in tagged.items()
        ]
        shape = None
        if tagged:
            path = next(iter(tagged.values()))[0]
            shape = await self._shape(f"{HF_URL}/{repo}/resolve/main/{path}")
        return ModelInfo(
            source=str(source),
            parameters=parameters,
            vision=projector > 0,
            shape=shape,
            variants=tuple(sorted(variants, key=lambda v: v.size)),
            sharded=not variants and any(_SHARD.search(p.removesuffix(".gguf")) for p, _ in files),
        )

    async def _inspect_ollama(self, source: Source) -> ModelInfo:
        tag = source.tag or "latest"
        repo = f"{OLLAMA_REGISTRY_URL}/v2/{source.owner or 'library'}/{source.name}"
        layers = _layers(await self._json(f"{repo}/manifests/{tag}"))
        model = next((d for kind, d, _ in layers if kind == "model"), None)
        if model is None:  # облачные модели Ollama весов не имеют
            raise GatewayError(
                400,
                "invalid_request_error",
                "У этой модели нет весов для локального запуска",
                param="source",
            )
        full = replace(source, tag=tag)
        return ModelInfo(
            source=str(full),
            parameters=None,
            vision=any(kind == "projector" for kind, _, _ in layers),
            shape=await self._shape(f"{repo}/blobs/{model}"),
            variants=(Variant(str(full), tag, sum(size for _, _, size in layers)),),
        )

    # --- установка с Hugging Face мимо `ollama pull` ----------------------------------------

    async def hf_files(self, source: Source) -> HfFiles:
        """Веса и проектор варианта по манифесту, который Hugging Face отдаёт для Ollama."""
        base = f"{HF_URL}/v2/{source.owner}/{source.name}"
        layers = _layers(await self._json(f"{base}/manifests/{source.tag or 'latest'}"))
        blobs = tuple((d, size) for kind, d, size in layers if kind in ("model", "projector"))
        params: dict[str, object] = {}
        for kind, digest, _ in layers:
            if kind == "params":
                raw = await self._json(f"{base}/blobs/{digest}")
                params = dict(raw) if isinstance(raw, dict) else {}
        if not blobs:
            raise source_not_found(str(source))
        return HfFiles(blobs, params)

    def hf_blob_url(self, source: Source, digest: str) -> str:
        return f"{HF_URL}/v2/{source.owner}/{source.name}/blobs/{digest}"

    @property
    def client(self) -> httpx.AsyncClient:
        """Клиент для потокового скачивания (переливание весов в Ollama)."""
        return self._client


def _layers(manifest: object) -> list[tuple[str, str, int]]:
    """Слои манифеста: `(вид, digest, размер)`; вид — конец mediaType (`model`, `projector`…)."""
    raw = manifest.get("layers") if isinstance(manifest, dict) else None
    return [
        (media.rsplit(".", 1)[-1], digest, size)
        for layer in _dicts(raw)
        if isinstance(media := layer.get("mediaType"), str)
        and isinstance(digest := layer.get("digest"), str)
        and (size := _int(layer.get("size"))) is not None
    ]


def _unreachable(url: str) -> GatewayError:
    name = "Реестр Ollama" if url.startswith(OLLAMA_REGISTRY_URL) else "Hugging Face"
    return GatewayError(502, "upstream_error", f"{name} не отвечает — нужен интернет")
