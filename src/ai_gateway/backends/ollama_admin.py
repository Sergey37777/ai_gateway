"""Управление моделями Ollama: установка, окно контекста, проверка, удаление (этап 12)."""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from dataclasses import dataclass

import httpx

from ai_gateway.backends.base import JsonObject

_UNLOAD_TIMEOUT = 15.0
# загрузка большой модели с диска и генерация на процессоре — это минуты
_LOAD_TIMEOUT = 600.0


class OllamaError(Exception):
    """Ollama отказала или недоступна; текст показывается пользователю."""


@dataclass(frozen=True, slots=True)
class LocalModel:
    name: str
    size: int


def _message(raw: str) -> str:
    try:
        body: object = json.loads(raw)
    except ValueError:
        body = None
    error = body.get("error") if isinstance(body, dict) else None
    return error if isinstance(error, str) else raw[:300] or "неизвестная ошибка"


class OllamaAdmin:
    def __init__(
        self,
        base_url: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = httpx.AsyncClient(
            base_url=base_url,
            timeout=httpx.Timeout(60.0, connect=5.0),
            transport=transport,
        )
        self._sleep = sleep

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _call(
        self, method: str, path: str, body: JsonObject | None = None, *, read_timeout: float = 60.0
    ) -> JsonObject:
        try:
            response = await self._client.request(
                method, path, json=body, timeout=httpx.Timeout(read_timeout, connect=5.0)
            )
        except httpx.ConnectError as error:
            raise OllamaError("Ollama недоступна") from error
        except httpx.HTTPError as error:
            raise OllamaError("Ollama не ответила вовремя") from error
        if response.status_code != 200:
            raise OllamaError(_message(response.text))
        if not response.content:
            return {}
        try:
            parsed: object = response.json()
        except ValueError as error:
            raise OllamaError("Ollama вернула некорректный ответ") from error
        return parsed if isinstance(parsed, dict) else {}

    async def models(self) -> list[LocalModel]:
        """Все модели Ollama."""
        return self._names(await self._call("GET", "/api/tags"))

    async def loaded(self) -> list[LocalModel]:
        """Модели в памяти. Размерам здесь верить нельзя: 0.40.13 занижает их в разы."""
        return self._names(await self._call("GET", "/api/ps"))

    @staticmethod
    def _names(body: JsonObject) -> list[LocalModel]:
        raw = body.get("models")
        result: list[LocalModel] = []
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, dict) and isinstance(name := item.get("name"), str):
                size = item.get("size")
                result.append(LocalModel(name, size if isinstance(size, int) else 0))
        return result

    async def show(self, model: str) -> JsonObject:
        return await self._call("POST", "/api/show", {"model": model})

    async def pull(self, model: str) -> AsyncIterator[tuple[int, int]]:
        """Скачивание; отдаёт `(скачано, всего)` по известным на этот момент файлам."""
        parts: dict[str, tuple[int, int]] = {}
        try:
            async with self._client.stream(
                "POST",
                "/api/pull",
                json={"model": model},
                timeout=httpx.Timeout(600.0, connect=5.0),
            ) as response:
                if response.status_code != 200:
                    raise OllamaError(_message((await response.aread()).decode(errors="replace")))
                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    event: object = json.loads(line)
                    if not isinstance(event, dict):
                        continue
                    if "error" in event:
                        raise OllamaError(_message(line))
                    digest, total = event.get("digest"), event.get("total")
                    if isinstance(digest, str) and isinstance(total, int):
                        done = event.get("completed")
                        parts[digest] = (done if isinstance(done, int) else 0, total)
                        yield sum(d for d, _ in parts.values()), sum(t for _, t in parts.values())
        except httpx.ConnectError as error:
            raise OllamaError("Ollama недоступна") from error
        except (httpx.HTTPError, ValueError) as error:
            raise OllamaError("Загрузка прервалась — повторите, она продолжится") from error

    async def has_blob(self, digest: str) -> bool:
        try:
            response = await self._client.head(f"/api/blobs/{digest}")
        except httpx.HTTPError as error:
            raise OllamaError("Ollama недоступна") from error
        return response.status_code == 200

    async def push_blob(self, digest: str, size: int, content: AsyncIterator[bytes]) -> None:
        """Передаёт файл в Ollama; контрольную сумму она проверяет сама."""
        try:
            response = await self._client.post(
                f"/api/blobs/{digest}",
                content=content,
                headers={"Content-Length": str(size)},
                timeout=httpx.Timeout(600.0, connect=5.0),
            )
        except httpx.HTTPError as error:
            raise OllamaError("Загрузка прервалась — повторите") from error
        if response.status_code not in (200, 201):
            raise OllamaError(_message(response.text))

    async def create(
        self,
        model: str,
        *,
        context_length: int,
        base: str | None = None,
        files: Mapping[str, str] | None = None,
        params: Mapping[str, object] | None = None,
    ) -> None:
        """Модель с закреплённым окном — из другой модели или из переданных файлов."""
        body: JsonObject = {
            "model": model,
            "parameters": {**(params or {}), "num_ctx": context_length},
            "stream": False,
        }
        if base is not None:
            body["from"] = base
        if files is not None:
            body["files"] = dict(files)
        await self._call("POST", "/api/create", body, read_timeout=_LOAD_TIMEOUT)

    async def delete(self, model: str) -> None:
        """Удаляет модель; веса, нужные другим моделям, Ollama оставляет."""
        if any(m.name in (model, f"{model}:latest") for m in await self.models()):
            await self._call("DELETE", "/api/delete", {"model": model})

    async def unload_all(self) -> None:
        """Освобождает видеопамять; модель, занятая ответом, не прерывается — это ошибка."""
        for model in await self.loaded():
            await self._call("POST", "/api/generate", {"model": model.name, "keep_alive": 0})
        waited = 0.0
        while await self.loaded():
            if waited >= _UNLOAD_TIMEOUT:
                raise OllamaError("Ollama занята другой моделью — повторите позже")
            await self._sleep(0.5)
            waited += 0.5
        await self._sleep(1.0)  # драйвер возвращает память не мгновенно

    async def probe(self, model: str) -> float | None:
        """Загружает модель и коротко генерирует; скорость в токенах в секунду."""
        body = await self._call(
            "POST",
            "/api/generate",
            {
                "model": model,
                "prompt": "Перечисли числа от одного до сорока словами.",
                "stream": False,
                "keep_alive": 60,
                "options": {"num_predict": 64},
            },
            read_timeout=_LOAD_TIMEOUT,
        )
        count, duration = body.get("eval_count"), body.get("eval_duration")
        if isinstance(count, int) and isinstance(duration, int) and duration > 0:
            return round(count / duration * 1e9, 1)
        return None
