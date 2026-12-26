"""GET /ui/config — настройки для Web UI; без авторизации, как /health."""

from typing import Annotated

from fastapi import APIRouter, Depends

from ai_gateway.api.deps import get_registry, get_settings
from ai_gateway.config import Settings
from ai_gateway.languages import LANGUAGES
from ai_gateway.registry import AnySpec, ModelRegistry, OllamaSpec, spec_kind

router = APIRouter()


def _model(spec: AnySpec) -> dict[str, object]:
    model: dict[str, object] = {"id": spec.name, "kind": spec_kind(spec)}
    if isinstance(spec, OllamaSpec):
        model["context_length"] = spec.context_length
    return model


@router.get("/ui/config")
async def ui_config(
    settings: Annotated[Settings, Depends(get_settings)],
    registry: Annotated[ModelRegistry, Depends(get_registry)],
) -> dict[str, object]:
    return {
        "max_upload_mb": settings.max_upload_mb,
        "max_document_mb": settings.max_document_mb,
        # сам ключ не отдаётся: UI лишь узнаёт, что его надо спросить
        "auth_required": bool(settings.api_key),
        "default_transcription": registry.default_transcription,
        # этап 7: null — разметка спикеров не настроена, UI её не предлагает
        "default_diarization": registry.default_diarization,
        # только реальные модели: алиасы нужны клиентам с захардкоженными именами
        "models": [_model(s) for s in registry.specs()],
        "languages": [{"code": code, "name": name} for code, name in LANGUAGES.items()],
    }
