"""Векторы текстов через `/api/embed` Ollama (этап 11).

Родной API, а не `/v1/embeddings`: только он принимает `num_gpu` (считать на процессоре, не
вытесняя чат и Whisper) и `truncate: false` (иначе длинный текст молча обрезается).
"""

import math
from collections.abc import Sequence

import httpx
from loguru import logger

from ai_gateway.backends.base import Embeddings, JsonObject
from ai_gateway.backends.ollama import map_ollama_error, map_ollama_transport_error
from ai_gateway.backends.openai_proxy import error_message
from ai_gateway.errors import GatewayError
from ai_gateway.registry import EmbeddingSpec


def _vector(raw: object) -> list[float] | None:
    """Непустой список конечных чисел; иначе `None`."""
    if not isinstance(raw, list) or not raw:
        return None
    vector = [float(x) for x in raw if isinstance(x, int | float) and math.isfinite(x)]
    return vector if len(vector) == len(raw) else None


class OllamaEmbedder:
    def __init__(
        self,
        base_url: str,
        *,
        read_timeout: float,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._client = httpx.AsyncClient(
            base_url=base_url,
            timeout=httpx.Timeout(connect=5.0, read=read_timeout, write=30.0, pool=5.0),
            transport=transport,
        )

    async def embed(self, spec: EmbeddingSpec, texts: Sequence[str]) -> Embeddings:
        """Векторы в порядке `texts`; приставки модели добавляет вызывающий."""
        payload: JsonObject = {
            "model": spec.model,
            "input": list(texts),
            "truncate": False,
            "options": {"num_gpu": 0} if spec.on_cpu else {},
        }
        try:
            response = await self._client.post("/api/embed", json=payload)
        except httpx.TransportError as error:
            raise map_ollama_transport_error(error) from error
        try:
            body: object = response.json()
        except ValueError:
            body = None
        if response.status_code != 200:
            message = error_message(body, response.text)
            raise map_ollama_error(spec.model, response.status_code, message, response.text)
        raw = body.get("embeddings") if isinstance(body, dict) else None
        vectors = [_vector(item) for item in raw] if isinstance(raw, list) else []
        good = [v for v in vectors if v is not None]
        if len(good) != len(texts):
            logger.warning("Ollama вернула {} векторов на {} текстов", len(good), len(texts))
            raise GatewayError(502, "upstream_error", "Ollama вернула некорректный ответ")
        tokens = body.get("prompt_eval_count") if isinstance(body, dict) else None
        return Embeddings(good, tokens if isinstance(tokens, int) else 0)

    async def aclose(self) -> None:
        await self._client.aclose()
