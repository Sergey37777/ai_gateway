"""Чат-бэкенд: HTTP-клиент к OpenAI-совместимому API Ollama и соответствие её ошибок."""

from collections.abc import Mapping

import httpx
from loguru import logger

from ai_gateway.backends.openai_proxy import LOG_LIMIT, OpenAiProxy
from ai_gateway.errors import GatewayError, model_unavailable
from ai_gateway.registry import OllamaSpec

# признаки нехватки памяти в тексте ошибки Ollama (сравнение по lower())
OOM_MARKERS: tuple[str, ...] = (
    "out of memory",
    "cudamalloc",
    "requires more system memory",
    "signal: killed",
    "llama-server process has terminated",
    "unexpected eof",
)

_PING_TIMEOUT = 2.0


def _is_oom(text: str) -> bool:
    lowered = text.lower()
    return any(marker in lowered for marker in OOM_MARKERS)


def map_ollama_error(model: str, status: int | None, message: str, raw: str) -> GatewayError:
    """Ошибка Ollama (HTTP-статус или чанк `error` посреди стрима) → ошибка шлюза."""
    if status == 404:
        logger.warning("Ollama: модель {} не найдена, тело {}", model, raw[:LOG_LIMIT])
        return model_unavailable(
            f"Модель {model} не скачана в Ollama: выполните `ollama pull {model}`"
        )
    if status == 400:
        return GatewayError(400, "invalid_request_error", message)
    # OOM — только в тексте 500 или в чанке-ошибке посреди стрима (status None), спец. §6.1
    if status == 503 or (status in (500, None) and (_is_oom(message) or _is_oom(raw))):
        logger.warning(
            "Ollama недоступна или не хватает памяти: статус {}, тело {}", status, raw[:LOG_LIMIT]
        )
        return model_unavailable(f"Ollama не смогла выполнить запрос к модели {model}")
    logger.warning("Ollama вернула ошибку: статус {}, тело {}", status, raw[:LOG_LIMIT])
    return GatewayError(502, "upstream_error", "Ошибка Ollama")


def map_ollama_transport_error(error: httpx.TransportError) -> GatewayError:
    """Ошибки соединения; ConnectTimeout (подкласс TimeoutException) проверяется раньше."""
    if isinstance(error, httpx.ConnectError | httpx.ConnectTimeout):
        return model_unavailable("Ollama недоступна")
    if isinstance(error, httpx.TimeoutException):
        return GatewayError(504, "upstream_timeout", "Ollama не ответила вовремя")
    return GatewayError(502, "upstream_error", "Соединение с Ollama прервано")


class OllamaChatBackend(OpenAiProxy[OllamaSpec]):
    """Прокси к `/v1/chat/completions` Ollama."""

    label = "Ollama"
    path = "/v1/chat/completions"
    bad_response = "Ollama вернула некорректный ответ"

    def __init__(
        self,
        base_url: str,
        *,
        read_timeout: float,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(
            httpx.AsyncClient(
                base_url=base_url,
                timeout=httpx.Timeout(connect=5.0, read=read_timeout, write=30.0, pool=5.0),
                transport=transport,
            )
        )

    def map_error(
        self,
        spec: OllamaSpec,
        status: int | None,
        message: str,
        raw: str,
        headers: Mapping[str, str],
    ) -> GatewayError:
        return map_ollama_error(spec.model, status, message, raw)

    def map_transport_error(self, error: httpx.TransportError) -> GatewayError:
        return map_ollama_transport_error(error)

    async def ping(self) -> bool:
        try:
            response = await self._client.get("/api/version", timeout=_PING_TIMEOUT)
        except Exception:  # noqa: BLE001 — любая ошибка означает «недоступна»
            return False
        return response.status_code == 200
