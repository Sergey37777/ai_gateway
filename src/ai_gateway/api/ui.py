"""GET /ui/config — настройки для Web UI; без авторизации, как /health."""

from collections.abc import Mapping
from typing import Annotated

from fastapi import APIRouter, Depends

from ai_gateway.api.deps import get_local_efforts, get_registry, get_settings, get_web_search
from ai_gateway.config import Settings
from ai_gateway.languages import LANGUAGES
from ai_gateway.local_efforts import LocalEfforts
from ai_gateway.reasoning import Levels
from ai_gateway.registry import (
    AnySpec,
    CloudSpec,
    GatewaySpec,
    ModelRegistry,
    OllamaSpec,
    spec_kind,
)
from ai_gateway.web_search.service import WebSearch

router = APIRouter()


def _levels(spec: AnySpec, local: Mapping[str, Levels]) -> Levels:
    if isinstance(spec, CloudSpec):
        return spec.efforts, spec.default_effort
    if isinstance(spec, OllamaSpec):
        return local.get(spec.model, (None, None))
    return None, None


def _model(spec: AnySpec, local: Mapping[str, Levels]) -> dict[str, object]:
    model: dict[str, object] = {"id": spec.name, "kind": spec_kind(spec)}
    if isinstance(spec, OllamaSpec | CloudSpec | GatewaySpec):
        model["context_length"] = spec.context_length
    if isinstance(spec, CloudSpec | GatewaySpec):
        model["cloud"] = True
    efforts, default_effort = _levels(spec, local)
    # нет поля — уровни рассуждений неизвестны: UI предложит общий список
    if efforts is not None:
        model["efforts"] = efforts
    if default_effort is not None:
        model["default_effort"] = default_effort
    if isinstance(spec, GatewaySpec):
        model["provider"] = spec.provider
    return model


@router.get("/ui/config")
async def ui_config(
    settings: Annotated[Settings, Depends(get_settings)],
    registry: Annotated[ModelRegistry, Depends(get_registry)],
    local_efforts: Annotated[LocalEfforts, Depends(get_local_efforts)],
    web: Annotated[WebSearch | None, Depends(get_web_search)],
) -> dict[str, object]:
    local = await local_efforts.lookup(
        {spec.model for spec in registry.specs() if isinstance(spec, OllamaSpec)}
    )
    return {
        "max_upload_mb": settings.max_upload_mb,
        "max_document_mb": settings.max_document_mb,
        # сам ключ не отдаётся: UI лишь узнаёт, что его надо спросить
        "auth_required": bool(settings.api_key),
        "default_transcription": registry.default_transcription,
        # этап 7: null — разметка спикеров не настроена, UI её не предлагает
        "default_diarization": registry.default_diarization,
        # этап 19: false — UI не предлагает искать в интернете
        "web_search": web is not None,
        # только реальные модели: алиасы нужны клиентам с захардкоженными именами
        # облачные — последними: UI по умолчанию берёт первую чат-модель, платной она быть не должна
        "models": [
            _model(s, local)
            for s in sorted(registry.specs(), key=lambda s: isinstance(s, CloudSpec | GatewaySpec))
        ],
        "languages": [{"code": code, "name": name} for code, name in LANGUAGES.items()],
    }
