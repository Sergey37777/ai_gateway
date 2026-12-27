"""Сторонний OpenAI-совместимый шлюз: чат и список моделей (этап 14)."""

import json
import re
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from dataclasses import dataclass
from urllib.parse import urlsplit

import httpx
from loguru import logger

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.openai_proxy import LOG_LIMIT, OpenAiProxy
from ai_gateway.errors import GatewayError, model_unavailable
from ai_gateway.registry import GatewaySpec

_CHAT = "/chat/completions"
_VERSION = re.compile(r"/v\d+[a-z0-9]*$")
# окно модели разные шлюзы называют по-разному; OpenAI его не сообщает вовсе
_CONTEXT_KEYS = ("context_length", "context_window", "max_model_len")


def _bad_url(message: str) -> GatewayError:
    return GatewayError(400, "invalid_request_error", message, param="url")


def candidate_urls(raw: str) -> list[str]:
    """Возможные адреса API по вставленной ссылке; первый — самый вероятный."""
    text = raw.strip()
    if "://" not in text:
        text = f"https://{text}"
    try:
        parts = urlsplit(text)
        host, _ = parts.hostname, parts.port
        httpx.URL(text)
    except (ValueError, httpx.InvalidURL) as error:
        raise _bad_url("Это не похоже на адрес шлюза") from error
    if parts.scheme not in ("http", "https") or not host or re.search(r"\s", text):
        raise _bad_url("Адрес шлюза начинается с https:// или http://")
    if parts.username is not None or parts.query or parts.fragment:
        raise _bad_url("В адресе не должно быть логина, «?» и «#»: ключ вводится отдельно")
    path = parts.path.rstrip("/")
    root = f"{parts.scheme}://{parts.netloc}"
    for tail in (_CHAT, "/models"):
        if path.endswith(tail):
            return [root + path.removesuffix(tail)]
    if _VERSION.search(path):
        return [root + path]
    versioned = f"{root}{path}/v1"
    return [versioned, root] if path == "" else [root + path, versioned]


@dataclass(frozen=True, slots=True)
class ListedModel:
    id: str
    # None — шлюз не сообщил окно
    context_length: int | None


def _listed(raw: object) -> ListedModel | None:
    if isinstance(raw, str):
        return ListedModel(raw, None) if raw else None
    if not isinstance(raw, dict):
        return None
    model_id = raw.get("id")
    if not isinstance(model_id, str) or not model_id:
        return None
    sizes = (raw.get(key) for key in _CONTEXT_KEYS)
    context = next((s for s in sizes if type(s) is int and s > 0), None)
    return ListedModel(model_id, context)


def _parse_catalog(text: str) -> list[ListedModel] | None:
    try:
        body: object = json.loads(text)
    except ValueError:
        return None
    if isinstance(body, dict):
        body = body.get("data", body.get("models"))
    if not isinstance(body, list):
        return None
    return [model for model in map(_listed, body) if model is not None]


class CustomGateway(OpenAiProxy[GatewaySpec]):
    """Запросы к одному шлюзу; `client` общий, поэтому адрес полный, а ключ — в каждом запросе."""

    def __init__(self, client: httpx.AsyncClient, *, name: str, url: str, key: str | None) -> None:
        super().__init__(client)
        self.label = f"шлюза «{name}»"
        self.path = url + _CHAT
        self.bad_response = (
            f"Шлюз «{name}» вернул непонятный ответ: проверьте адрес на вкладке «Модели»"
        )
        self._name = name
        self._url = url
        self._key = key

    def headers(self) -> dict[str, str]:
        return {} if self._key is None else {"Authorization": f"Bearer {self._key}"}

    def _clean(self, text: str) -> str:
        """Некоторые шлюзы повторяют ключ в тексте ошибки."""
        return text if self._key is None else text.replace(self._key, "…")

    def parse_object(self, raw: str) -> JsonObject:
        return super().parse_object(self._clean(raw))

    def map_error(
        self,
        spec: GatewaySpec | None,
        status: int | None,
        message: str,
        raw: str,
        headers: Mapping[str, str],
    ) -> GatewayError:
        name, message = self._name, self._clean(message)
        logger.warning("Шлюз «{}»: статус {}, тело {}", name, status, self._clean(raw)[:LOG_LIMIT])
        if status == 401:
            # не 401: клиент решил бы, что не подошёл ключ ai_gateway
            return GatewayError(502, "gateway_key_rejected", f"Шлюз «{name}» не принял ключ")
        if status == 402:
            return GatewayError(
                402, "gateway_no_credits", f"На счёте шлюза «{name}» не хватает средств"
            )
        if status == 403:
            return GatewayError(
                403, "gateway_forbidden", f"Шлюз «{name}» отклонил запрос: {message[:200]}"
            )
        if status == 404:
            return model_unavailable(
                f"Шлюз «{name}» не нашёл модель или адрес: проверьте их на вкладке «Модели»"
            )
        if status == 429:
            retry = headers.get("retry-after")
            return GatewayError(
                429,
                "rate_limited",
                f"Шлюз «{name}» перегружен или исчерпан лимит запросов: повторите позже",
                headers=None if retry is None else {"Retry-After": retry},
            )
        if status in (400, 413, 422):
            return GatewayError(400, "invalid_request_error", message)
        if status in (408, 504):
            return GatewayError(504, "upstream_timeout", f"Шлюз «{name}» не ответил вовремя")
        if status == 503:
            return model_unavailable(f"Модель шлюза «{name}» сейчас недоступна")
        if status is not None and 300 <= status < 400:
            target = headers.get("location", "другой адрес")
            return GatewayError(
                502, "upstream_error", f"Шлюз «{name}» переехал: укажите его адрес — {target}"
            )
        return GatewayError(502, "upstream_error", f"Ошибка шлюза «{name}»: {message[:200]}")

    def map_transport_error(self, error: httpx.TransportError) -> GatewayError:
        if isinstance(error, httpx.ConnectError | httpx.ConnectTimeout):
            return model_unavailable(f"Шлюз «{self._name}» недоступен: проверьте адрес и интернет")
        if isinstance(error, httpx.TimeoutException):
            return GatewayError(504, "upstream_timeout", f"Шлюз «{self._name}» не ответил вовремя")
        return GatewayError(502, "upstream_error", f"Соединение со шлюзом «{self._name}» прервано")

    async def complete(self, spec: GatewaySpec, payload: JsonObject) -> JsonObject:
        body = await super().complete(spec, payload)
        if not isinstance(body.get("choices"), list):
            raise GatewayError(502, "upstream_error", self.bad_response)
        return body

    @asynccontextmanager
    async def stream(
        self, spec: GatewaySpec, payload: JsonObject
    ) -> AsyncIterator[AsyncIterator[JsonObject]]:
        async with super().stream(spec, payload) as chunks:
            yield self._not_empty(chunks)

    async def _not_empty(self, chunks: AsyncIterator[JsonObject]) -> AsyncIterator[JsonObject]:
        """Вместо потока пришла страница или обычный JSON — ошибка, а не пустой ответ."""
        empty = True
        async for chunk in chunks:
            empty = False
            yield chunk
        if empty:
            raise GatewayError(502, "upstream_error", self.bad_response)

    async def catalog(self) -> list[ListedModel] | None:
        """Модели шлюза; `None` — списка он не отдаёт."""
        try:
            response = await self._client.get(
                f"{self._url}/models", headers=self.headers(), timeout=20.0
            )
        except httpx.TransportError as error:
            raise self.map_transport_error(error) from error
        if response.status_code == 401 or 300 <= response.status_code < 400:
            raise self.map_error(None, response.status_code, "", response.text, response.headers)
        return _parse_catalog(response.text) if response.status_code == 200 else None
