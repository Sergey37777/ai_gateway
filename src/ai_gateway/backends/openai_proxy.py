"""Прокси к чужому `/chat/completions` (OpenAI-совместимому): общее для Ollama и OpenRouter."""

import json
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager

import httpx
from loguru import logger

from ai_gateway.backends.base import JsonObject
from ai_gateway.errors import GatewayError

LOG_LIMIT = 500


def error_message(body: object, raw_text: str) -> str:
    """Сообщение из `{"error": {"message": ...}}` или `{"error": "..."}`, иначе текст тела."""
    if isinstance(body, dict):
        error = body.get("error")
        if isinstance(error, str):
            return error
        if isinstance(error, dict):
            message = error.get("message")
            if isinstance(message, str):
                return message
    return raw_text


class OpenAiProxy[SpecT](ABC):
    """Тело ответа отдаётся как есть; ошибки переводит наследник."""

    label: str
    path: str
    bad_response: str

    def __init__(self, client: httpx.AsyncClient) -> None:
        self._client = client

    @abstractmethod
    def map_error(
        self,
        spec: SpecT,
        status: int | None,
        message: str,
        raw: str,
        headers: Mapping[str, str],
    ) -> GatewayError:
        """Ошибка ответа (HTTP-статус) или чанка `error` посреди стрима (`None`)."""

    @abstractmethod
    def map_transport_error(self, error: httpx.TransportError) -> GatewayError: ...

    def headers(self) -> dict[str, str]:
        return {}

    def parse_object(self, raw: str) -> JsonObject:
        """JSON-объект из строки; иначе 502."""
        try:
            parsed: object = json.loads(raw)
        except ValueError:
            parsed = None
        if not isinstance(parsed, dict):
            logger.warning("Некорректные данные от {}: {}", self.label, raw[:LOG_LIMIT])
            raise GatewayError(502, "upstream_error", self.bad_response)
        return parsed

    def error_from_response(self, spec: SpecT, response: httpx.Response, raw: str) -> GatewayError:
        try:
            body: object = json.loads(raw)
        except ValueError:
            body = None
        message = error_message(body, raw)
        return self.map_error(spec, response.status_code, message, raw, response.headers)

    async def complete(self, spec: SpecT, payload: JsonObject) -> JsonObject:
        try:
            response = await self._client.post(
                self.path, json=payload | {"stream": False}, headers=self.headers()
            )
        except httpx.TransportError as error:
            raise self.map_transport_error(error) from error
        if response.status_code != 200:
            raise self.error_from_response(spec, response, response.text)
        return self.parse_object(response.text)

    @asynccontextmanager
    async def stream(
        self, spec: SpecT, payload: JsonObject
    ) -> AsyncIterator[AsyncIterator[JsonObject]]:
        request = self._client.build_request(
            "POST", self.path, json=payload | {"stream": True}, headers=self.headers()
        )
        try:
            response = await self._client.send(request, stream=True)
        except httpx.TransportError as error:
            raise self.map_transport_error(error) from error
        try:
            if response.status_code != 200:
                try:
                    raw = (await response.aread()).decode("utf-8", errors="replace")
                except httpx.TransportError as error:
                    raise self.map_transport_error(error) from error
                raise self.error_from_response(spec, response, raw)
            yield self._chunks(spec, response)
        finally:
            await response.aclose()

    async def _chunks(self, spec: SpecT, response: httpx.Response) -> AsyncIterator[JsonObject]:
        try:
            async for line in response.aiter_lines():
                if not line.startswith("data:"):
                    continue  # пустые строки и `:`-комментарии
                data = line.removeprefix("data:").strip()
                if data == "[DONE]":
                    return
                chunk = self.parse_object(data)
                if "error" in chunk:
                    raise self.map_error(spec, None, error_message(chunk, data), data, {})
                yield chunk
        except httpx.TransportError as error:
            raise self.map_transport_error(error) from error

    async def aclose(self) -> None:
        await self._client.aclose()
