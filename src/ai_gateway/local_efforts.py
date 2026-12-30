"""Уровни рассуждений локальных моделей: их называет сама Ollama (`thinking` в `/api/show`)."""

import asyncio
import contextlib
import time
from collections.abc import Awaitable, Callable, Collection, Mapping

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.ollama_admin import OllamaError
from ai_gateway.reasoning import EFFORTS, Levels, ReasoningEffort, parse_effort

# модель могли обновить или переустановить
_TTL = 600.0
# Ollama не запущена или модель ещё не скачана
_RETRY = 30.0
# страница не ждёт Ollama дольше: уровни появятся при следующем чтении настроек
_WAIT = 1.0
# у модели с простым переключателем Ollama считает «включить» любой уровень
_ON: ReasoningEffort = "medium"


def parse_thinking(raw: object) -> Levels:
    """Уровни и уровень по умолчанию из `{"values": [...], "default": ...}`.

    `values` — `true`/`false` (переключатель) или названия уровней. Без описания уровни
    неизвестны (`None`); у модели, которая не рассуждает, остаётся один `none`.
    """
    values = raw.get("values") if isinstance(raw, dict) else None
    if not isinstance(raw, dict) or not isinstance(values, list):
        return None, None
    off = False in values or "none" in values
    levels: list[ReasoningEffort] = [
        effort for effort in EFFORTS if effort != "none" and effort in values
    ]
    named = any(isinstance(value, str) and value != "none" for value in values)
    if named and not levels:
        return None, None  # свои названия уровней: в запросе их не передать
    switch = not named and off and True in values
    if switch:
        levels = [_ON]
    efforts: tuple[ReasoningEffort, ...] = ("none", *levels) if off else tuple(levels)
    given = raw.get("default")
    if given is False:
        default: ReasoningEffort | None = "none"
    elif given is True:
        default = _ON if switch else None
    else:
        default = parse_effort(given)
    return efforts, default if default in efforts else None


class LocalEfforts:
    """Помнит ответы Ollama; недоступная Ollama ни страницу, ни шлюз не задерживает."""

    def __init__(
        self,
        show: Callable[[str], Awaitable[JsonObject]],
        *,
        clock: Callable[[], float] = time.monotonic,
        wait: float = _WAIT,
    ) -> None:
        self._show = show
        self._clock = clock
        self._wait = wait
        self._known: dict[str, Levels] = {}
        self._ask_at: dict[str, float] = {}
        self._tasks: set[asyncio.Task[None]] = set()

    async def lookup(self, models: Collection[str]) -> Mapping[str, Levels]:
        """Известные уровни; о новых моделях спрашивает и недолго ждёт, прежние обновляет в фоне."""
        now = self._clock()
        fresh: list[asyncio.Task[None]] = []
        for model in models:
            if now < self._ask_at.get(model, now):
                continue
            # до ответа повторно не спрашивать: страниц может быть открыто несколько
            self._ask_at[model] = now + _RETRY
            task = asyncio.create_task(self._ask(model))
            self._tasks.add(task)
            task.add_done_callback(self._tasks.discard)
            if model not in self._known:
                fresh.append(task)
        if fresh:
            await asyncio.wait(fresh, timeout=self._wait)
        return self._known

    async def _ask(self, model: str) -> None:
        # прежний ответ при сбое остаётся
        with contextlib.suppress(OllamaError):
            body = await self._show(model)
            self._known[model] = parse_thinking(body.get("thinking"))
            self._ask_at[model] = self._clock() + _TTL

    async def aclose(self) -> None:
        tasks = list(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
