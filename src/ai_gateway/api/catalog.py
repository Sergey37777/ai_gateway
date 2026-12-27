"""`/api/gpu`, `/api/catalog…`, `/api/models…` — браузер и установка чат-моделей (этап 12)."""

import re
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import Response

from ai_gateway.api.deps import get_hub, get_installer, get_registry
from ai_gateway.api.transcriptions import iso
from ai_gateway.errors import GatewayError
from ai_gateway.hub import CatalogItem, ModelHub, ModelInfo, parse_source
from ai_gateway.installed import InstalledModel
from ai_gateway.installer import InstallState, ModelInstaller
from ai_gateway.registry import ModelRegistry, WhisperSpec

router = APIRouter()

MIN_CONTEXT, MAX_CONTEXT = 2048, 4 * 1024 * 1024
_NAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,62}")
# видеопамять Whisper в float16, МБ: turbo замерен (2146), остальные — по размеру весов
_WHISPER_MB = {"tiny": 500, "base": 600, "small": 1200, "medium": 2600, "large-v3-turbo": 2300}
_WHISPER_LARGE_MB = 4500

Hub = Annotated[ModelHub, Depends(get_hub)]
Installer = Annotated[ModelInstaller, Depends(get_installer)]
Context = Annotated[int, Field(ge=MIN_CONTEXT, le=MAX_CONTEXT)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InstallIn(_Strict):
    source: Annotated[str, Field(max_length=300)]
    name: str
    context_length: Context


class ContextIn(_Strict):
    context_length: Context


def check_name(name: str) -> None:
    """Имя модели в шлюзе; неподходящее — 400."""
    if not _NAME.fullmatch(name):
        raise GatewayError(
            400,
            "invalid_request_error",
            "Имя — до 63 знаков: строчные латинские буквы, цифры, точка, дефис, подчёркивание",
            param="name",
        )


def _item_json(item: CatalogItem) -> dict[str, object]:
    return {
        "source": item.source,
        "title": item.title,
        "downloads": item.downloads,
        "likes": item.likes,
        "parameters": item.parameters,
        "architecture": item.architecture,
        "context_length": item.context_length,
        "gated": item.gated,
        "created_at": item.created_at,
    }


def _info_json(info: ModelInfo) -> dict[str, object]:
    shape = info.shape
    return {
        "source": info.source,
        "architecture": None if shape is None else shape.architecture,
        "parameters": info.parameters,
        "context_length": None if shape is None else shape.context_length,
        "vision": info.vision,
        "sharded": info.sharded,
        # base_bytes — память без контекста: веса, проектор и буферы вычислений
        "variants": [
            {
                "source": v.source,
                "tag": v.tag,
                "size": v.size,
                "base_bytes": v.size + (0 if shape is None else shape.overhead_bytes),
            }
            for v in info.variants
        ],
        # пусто — устройство модели неизвестно, оценить контекст нельзя
        "context": []
        if shape is None
        else [{"tokens": c, "bytes": shape.context_bytes(c)} for c in shape.contexts()],
    }


def _model_json(model: InstalledModel, *, checking: bool) -> dict[str, object]:
    check = model.check
    return {
        "name": model.name,
        "source": model.source,
        "context_length": model.context_length,
        "max_context_length": model.max_context_length,
        "size": model.size_bytes,
        "checking": checking,
        "partly_in_ram": model.partly_in_ram,
        "check": None
        if check is None
        else {
            "vram_mb": check.vram_mb,
            "tokens_per_second": check.tokens_per_second,
            "error": check.error,
            "checked_at": iso(check.checked_at),
        },
    }


def _install_json(state: InstallState) -> dict[str, object]:
    return {
        "name": state.name,
        "source": state.source,
        "context_length": state.context_length,
        "stage": state.stage,
        "completed": state.completed,
        "total": state.total,
        "error": state.error,
    }


@router.get("/gpu")
async def gpu(
    installer: Installer, registry: Annotated[ModelRegistry, Depends(get_registry)]
) -> dict[str, object]:
    state = await installer.gpu_state()
    whisper = next(
        (
            s.model
            for s in registry.specs()
            if isinstance(s, WhisperSpec) and s.name == registry.default_transcription
        ),
        "",
    )
    return {
        "gpu": None
        if state.gpu is None
        else {
            "name": state.gpu.name,
            "total_mb": state.gpu.total_mb,
            "used_mb": state.gpu.used_mb,
        },
        "baseline_mb": state.baseline_mb,
        "baseline_known": state.baseline_known,
        "whisper_mb": _WHISPER_MB.get(whisper, _WHISPER_LARGE_MB),
    }


@router.get("/catalog")
async def catalog(
    hub: Hub,
    q: Annotated[str, Query(max_length=100)] = "",
    everyone: Annotated[bool, Query(alias="all")] = False,
) -> dict[str, object]:
    return {"data": [_item_json(i) for i in await hub.search(q.strip(), everyone=everyone)]}


@router.get("/catalog/model")
async def catalog_model(
    installer: Installer, source: Annotated[str, Query(max_length=300)]
) -> dict[str, object]:
    return _info_json(await installer.inspect(parse_source(source)))


@router.get("/models")
async def list_models(installer: Installer) -> dict[str, object]:
    return {
        "data": [
            _model_json(m, checking=m.name in installer.checking) for m in await installer.models()
        ],
        "installs": [_install_json(s) for s in installer.installs.values()],
        "ollama": [{"source": m.name, "size": m.size} for m in await installer.foreign_models()],
    }


@router.post("/models", status_code=202)
async def install(body: InstallIn, installer: Installer) -> dict[str, object]:
    check_name(body.name)
    source = parse_source(body.source)
    if source.tag is None:
        raise GatewayError(400, "invalid_request_error", "Не выбран вариант модели", param="source")
    return _install_json(await installer.install(source, body.name, body.context_length))


@router.patch("/models/{name}", status_code=202)
async def change_context(name: str, body: ContextIn, installer: Installer) -> Response:
    await installer.set_context(name, body.context_length)
    return Response(status_code=202)


@router.post("/models/{name}/check", status_code=202)
async def check(name: str, installer: Installer) -> Response:
    await installer.check(name)
    return Response(status_code=202)


@router.delete("/models/{name}", status_code=204)
async def remove(name: str, installer: Installer) -> Response:
    await installer.remove(name)
    return Response(status_code=204)
