"""`/api/gateways…` — сторонние OpenAI-совместимые шлюзы и их модели (этап 14)."""

import uuid
from dataclasses import asdict
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from starlette.responses import Response

from ai_gateway.api.catalog import check_name
from ai_gateway.api.deps import get_gateways
from ai_gateway.errors import GatewayError
from ai_gateway.gateways import GatewayModel, GatewayService, GatewayState

router = APIRouter(prefix="/gateways")

Gateways = Annotated[GatewayService, Depends(get_gateways)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GatewayIn(_Strict):
    name: str
    url: Annotated[str, Field(max_length=500)]
    key: SecretStr | None = None


class GatewayPatch(_Strict):
    name: str | None = None
    url: Annotated[str, Field(max_length=500)] | None = None
    key: SecretStr | None = None


class ModelIn(_Strict):
    model: Annotated[str, Field(max_length=200)]
    name: str
    context_length: Annotated[int, Field(ge=2048, le=10_000_000)]


def _bad(message: str, param: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param=param)


def _name(raw: str) -> str:
    name = raw.strip()
    if not (1 <= len(name) <= 40 and name.isprintable()):
        raise _bad("Название шлюза — от 1 до 40 знаков", "name")
    return name


def _key(raw: SecretStr | None) -> str | None:
    key = "" if raw is None else raw.get_secret_value().strip()
    if len(key) > 500 or not key.isascii() or not key.isprintable() or " " in key:
        raise _bad("Это не похоже на ключ", "key")
    return key or None


def _model_json(model: GatewayModel) -> dict[str, object]:
    return {
        "name": model.name,
        "model": model.model,
        "context_length": model.context_length,
    }


def _json(state: GatewayState) -> dict[str, object]:
    return {
        "id": str(state.id),
        "name": state.name,
        "url": state.url,
        "key_hint": state.key_hint,
        "models": [_model_json(model) for model in state.models],
    }


@router.get("")
async def list_gateways(gateways: Gateways) -> dict[str, object]:
    return {"data": [_json(state) for state in await gateways.states()]}


@router.post("", status_code=201)
async def create_gateway(body: GatewayIn, gateways: Gateways) -> dict[str, object]:
    return _json(await gateways.create(_name(body.name), body.url, _key(body.key)))


@router.patch("/{gateway_id}")
async def update_gateway(
    gateway_id: uuid.UUID, body: GatewayPatch, gateways: Gateways
) -> dict[str, object]:
    # ключа нет в запросе — оставить прежний; null — убрать
    key: str | None | Literal[False] = _key(body.key) if "key" in body.model_fields_set else False
    name = None if body.name is None else _name(body.name)
    return _json(await gateways.update(gateway_id, name=name, url=body.url, key=key))


@router.delete("/{gateway_id}", status_code=204)
async def delete_gateway(gateway_id: uuid.UUID, gateways: Gateways) -> Response:
    await gateways.remove(gateway_id)
    return Response(status_code=204)


@router.get("/{gateway_id}/catalog")
async def catalog(gateway_id: uuid.UUID, gateways: Gateways) -> dict[str, object]:
    models = await gateways.catalog(gateway_id)
    return {"listed": models is not None, "data": [asdict(model) for model in models or []]}


@router.post("/{gateway_id}/models", status_code=201)
async def add_model(gateway_id: uuid.UUID, body: ModelIn, gateways: Gateways) -> dict[str, object]:
    check_name(body.name)
    model = body.model.strip()
    if not model or not model.isprintable():
        raise _bad("Укажите имя модели", "model")
    return _model_json(await gateways.add_model(gateway_id, model, body.name, body.context_length))


@router.post("/models/{name}/check")
async def check_model(name: str, gateways: Gateways) -> dict[str, object]:
    return asdict(await gateways.check(name))


@router.delete("/models/{name}", status_code=204)
async def delete_model(name: str, gateways: Gateways) -> Response:
    await gateways.remove_model(name)
    return Response(status_code=204)
