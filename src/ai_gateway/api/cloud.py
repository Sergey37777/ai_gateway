"""`/api/cloud…` — ключ OpenRouter, предел трат и облачные модели (этап 13)."""

from dataclasses import asdict
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from starlette.responses import Response

from ai_gateway.api.catalog import check_name
from ai_gateway.api.deps import get_cloud
from ai_gateway.cloud import CloudService
from ai_gateway.errors import GatewayError

router = APIRouter(prefix="/cloud")

Cloud = Annotated[CloudService, Depends(get_cloud)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class KeyIn(_Strict):
    key: SecretStr


class SettingsIn(_Strict):
    monthly_limit_usd: Annotated[float, Field(ge=0, le=100_000)] | None = None
    private: bool | None = None


class ModelIn(_Strict):
    model: Annotated[str, Field(max_length=200)]
    name: str


async def _state_json(cloud: CloudService) -> dict[str, object]:
    models = [asdict(m) for m in await cloud.models()]
    return {**asdict(await cloud.state()), "models": models}


@router.get("")
async def state(cloud: Cloud) -> dict[str, object]:
    return await _state_json(cloud)


@router.put("/key")
async def set_key(body: KeyIn, cloud: Cloud) -> dict[str, object]:
    key = body.key.get_secret_value().strip()
    if not (10 <= len(key) <= 300 and key.isascii() and key.isprintable() and " " not in key):
        raise GatewayError(400, "invalid_request_error", "Это не похоже на ключ", param="key")
    await cloud.set_key(key)
    return await _state_json(cloud)


@router.delete("/key", status_code=204)
async def remove_key(cloud: Cloud) -> Response:
    await cloud.remove_key()
    return Response(status_code=204)


@router.patch("")
async def configure(body: SettingsIn, cloud: Cloud) -> dict[str, object]:
    await cloud.configure(monthly_limit_usd=body.monthly_limit_usd, private=body.private)
    return await _state_json(cloud)


@router.get("/catalog")
async def catalog(cloud: Cloud) -> dict[str, object]:
    return {"data": [asdict(offer) for offer in await cloud.offers()]}


@router.post("/models", status_code=201)
async def add_model(body: ModelIn, cloud: Cloud) -> dict[str, object]:
    check_name(body.name)
    return asdict(await cloud.add(body.model, body.name))


@router.delete("/models/{name}", status_code=204)
async def remove_model(name: str, cloud: Cloud) -> Response:
    await cloud.remove(name)
    return Response(status_code=204)
