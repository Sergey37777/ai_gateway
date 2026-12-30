"""Уровни рассуждений локальных моделей: разбор ответа Ollama и кэш."""

import asyncio

import pytest

from ai_gateway.backends.base import JsonObject
from ai_gateway.backends.ollama_admin import OllamaError
from ai_gateway.local_efforts import LocalEfforts, parse_thinking
from tests.fakes import FakeClock

SWITCH = {"values": [False, True], "default": True}
ON = (("none", "medium"), "medium")


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        # gemma4: включено или выключено
        (SWITCH, ON),
        ({"values": [False, True], "default": False}, (("none", "medium"), "none")),
        # gpt-oss: уровни, отключить нельзя
        (
            {"values": ["high", "low", "medium"], "default": "medium"},
            (("low", "medium", "high"), "medium"),
        ),
        ({"values": [False, "low", "max"], "default": "low"}, (("none", "low", "max"), "low")),
        ({"values": ["none", "low"], "default": "none"}, (("none", "low"), "none")),
        # не рассуждает
        ({"values": [False], "default": False}, (("none",), "none")),
        # рассуждает всегда одинаково
        ({"values": [True], "default": True}, ((), None)),
        # свои названия уровней и отсутствие описания — неизвестно
        ({"values": ["deep"], "default": "deep"}, (None, None)),
        (None, (None, None)),
        ({"values": None}, (None, None)),
    ],
)
def test_parse_thinking(raw, expected):
    assert parse_thinking(raw) == expected


class Show:
    """`/api/show`: отвечает, отказывает или молчит, пока не разрешат."""

    def __init__(self) -> None:
        self.calls = 0
        self.up = True
        self.gate: asyncio.Event | None = None

    async def __call__(self, model: str) -> JsonObject:
        self.calls += 1
        if self.gate is not None:
            await self.gate.wait()
        if not self.up:
            raise OllamaError("Ollama недоступна")
        return {"thinking": SWITCH}


async def test_answer_is_remembered_and_refreshed_later():
    show, clock = Show(), FakeClock()
    efforts = LocalEfforts(show, clock=clock)
    for _ in range(3):
        assert (await efforts.lookup({"gemma"}))["gemma"] == ON
    assert show.calls == 1
    clock.advance(601)
    # Ollama остановлена: прежний ответ остаётся
    show.up = False
    assert (await efforts.lookup({"gemma"}))["gemma"] == ON
    await asyncio.sleep(0)  # обновление идёт в фоне
    assert show.calls == 2
    assert (await efforts.lookup({"gemma"}))["gemma"] == ON


async def test_ollama_down_then_started():
    show, clock = Show(), FakeClock()
    show.up = False
    efforts = LocalEfforts(show, clock=clock)
    assert "gemma" not in await efforts.lookup({"gemma"})
    show.up = True
    assert "gemma" not in await efforts.lookup({"gemma"})
    assert show.calls == 1  # каждая страница Ollama не дёргает
    clock.advance(31)
    assert (await efforts.lookup({"gemma"}))["gemma"] == ON


async def test_silent_ollama_does_not_hold_the_page():
    show = Show()
    show.gate = asyncio.Event()
    efforts = LocalEfforts(show, clock=FakeClock(), wait=0.01)
    assert "gemma" not in await efforts.lookup({"gemma"})
    show.gate.set()
    await asyncio.sleep(0.01)
    # ответ дошёл после: следующая страница его уже видит
    assert (await efforts.lookup({"gemma"}))["gemma"] == ON
    assert show.calls == 1


async def test_close_cancels_pending():
    show = Show()
    show.gate = asyncio.Event()
    efforts = LocalEfforts(show, clock=FakeClock(), wait=0)
    await efforts.lookup({"gemma"})
    await asyncio.wait_for(efforts.aclose(), 1)
