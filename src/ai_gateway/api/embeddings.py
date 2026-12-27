"""POST /v1/embeddings — векторы текстов, совместимо с OpenAI (этап 11)."""

import base64
import struct
from typing import Annotated, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from ai_gateway.api.deps import get_embedder, get_registry
from ai_gateway.backends.base import EmbeddingBackend
from ai_gateway.errors import GatewayError
from ai_gateway.registry import ModelRegistry

router = APIRouter()

MAX_INPUTS = 256


class EmbeddingRequest(BaseModel):
    """`input` проверяется вручную: у объединения типов pydantic теряет имя поля в ошибке."""

    model: str
    input: object
    encoding_format: Literal["float", "base64"] = "float"
    dimensions: Annotated[int, Field(ge=1)] | None = None


def _texts(raw: object) -> list[str]:
    items = raw if isinstance(raw, list) else [raw]
    texts = [item for item in items if isinstance(item, str) and item]
    if not texts or len(texts) != len(items) or len(texts) > MAX_INPUTS:
        raise GatewayError(
            400,
            "invalid_request_error",
            f"input — непустая строка или список до {MAX_INPUTS} непустых строк",
            param="input",
        )
    return texts


def _encode(vector: list[float], encoding: Literal["float", "base64"]) -> list[float] | str:
    if encoding == "float":
        return vector
    return base64.b64encode(struct.pack(f"<{len(vector)}f", *vector)).decode()


@router.post("/embeddings")
async def embeddings(
    body: EmbeddingRequest,
    registry: Annotated[ModelRegistry, Depends(get_registry)],
    backend: Annotated[EmbeddingBackend, Depends(get_embedder)],
) -> dict[str, object]:
    spec = registry.resolve(body.model, "embedding")
    texts = _texts(body.input)
    if body.dimensions is not None:
        raise GatewayError(
            400, "invalid_request_error", "Размер вектора не меняется", param="dimensions"
        )
    result = await backend.embed(spec, texts)
    return {
        "object": "list",
        "model": spec.name,
        "data": [
            {"object": "embedding", "index": i, "embedding": _encode(v, body.encoding_format)}
            for i, v in enumerate(result.vectors)
        ],
        "usage": {"prompt_tokens": result.tokens, "total_tokens": result.tokens},
    }
