"""Инструменты MCP базы знаний: агент ищет, читает и предлагает (этап 18)."""

import re
import uuid
from typing import Any

import pytest

from ai_gateway.knowledge import Page, render
from tests.conftest import GatewayClient
from tests.test_agents import agent, call, index

SOLUTION = {
    "title": "Docker из SSH не видит вход",
    "problem": "docker pull по SSH на Windows завершается ошибкой",
    "symptoms": "A specified logon session does not exist",
    "solution": "Задать DOCKER_CONFIG с пустым auths",
}
KEY = "sk-ant-api03-" + "a1B2" * 8


async def accept(client: GatewayClient, **changes: Any) -> Page:
    """Принимает самое раннее предложение и обновляет индекс."""
    store = client.app.state.knowledge
    proposal = (await store.proposals())[0]
    content = proposal.content
    page = None if content.page is None else await store.page(content.page)
    sections = ({} if page is None else page.sections) | content.sections | changes
    title = content.title or ("" if page is None else page.title)
    done = await store.accept(
        proposal.id,
        None if page is None else page.revision,
        title,
        {name: text for name, text in sections.items() if text},
        None,
    )
    await index(client)
    assert isinstance(done, Page)
    return done


async def test_tools_and_hints(make_client):
    client = await make_client()
    async with agent(client) as session:
        tools = {t.name: t for t in (await session.list_tools()).tools}
        rules = (session.instructions or "").lower()
    assert set(tools) == {
        "search_archive",
        "read_material",
        "list_materials",
        "search_knowledge",
        "read_solution",
        "save_solution",
        "update_solution",
    }
    for name, tool in tools.items():
        assert tool.annotations is not None
        writes = name in ("save_solution", "update_solution")
        assert tool.annotations.read_only_hint is not writes
        assert tool.annotations.destructive_hint is False
    assert set(tools["save_solution"].input_schema["required"]) == {"title", "problem", "solution"}
    assert set(tools["update_solution"].input_schema["required"]) == {"id", "revision", "reason"}
    for word in ("search_knowledge", "save_solution", "update_solution", "согласи", "парол"):
        assert word in rules


async def test_solution_is_hidden_until_accepted(make_client):
    client = await make_client()
    assert "пока нет решений" in await call(client, "search_knowledge", query="docker")
    saved = await call(client, "save_solution", author="Claude Opus 5.6", **SOLUTION)
    assert "ждёт подтверждения" in saved
    pid = re.search(r"proposal:([0-9a-f-]{36})", saved)
    assert pid is not None
    await index(client)
    assert "пока нет решений" in await call(client, "search_knowledge", query="docker")
    hidden = await call(client, "read_solution", id=f"solution:{pid[1]}")
    assert hidden == await call(client, "read_solution", id=f"solution:{uuid.uuid4()}")
    assert hidden.startswith("ОШИБКА: Страница не найдена")

    page = await accept(client)
    found = await call(client, "search_knowledge", query="docker logon session")
    assert f"id: solution:{page.id}" in found and SOLUTION["problem"] in found
    text = await call(client, "read_solution", id=f"solution:{page.id}")
    assert render(page.title, page.sections) in text and "revision: 1" in text
    assert "Ничего не найдено" in await call(client, "search_knowledge", query="трактор")
    # архив и база знаний — разные инструменты
    for tool, arguments in (("search_archive", {"query": "docker"}), ("list_materials", {})):
        assert SOLUTION["title"] not in await call(client, tool, **arguments)
    [version] = await client.app.state.knowledge.versions(page.id)
    assert version.author == "Claude Opus 5.6"


async def test_update_proposes_only_what_changed(make_client):
    client = await make_client()
    await call(client, "save_solution", **SOLUTION)
    page = await accept(client)
    target = {"id": f"solution:{page.id}", "revision": 1, "reason": "нашлась причина"}
    text = await call(
        client,
        "update_solution",
        **target,
        cause="wincred недоступен",
        problem=SOLUTION["problem"],
        symptoms="",
        title=page.title,
    )
    assert "ждёт подтверждения" in text
    [proposal] = await client.app.state.knowledge.proposals()
    assert proposal.content.sections == {"symptoms": "", "cause": "wincred недоступен"}
    assert (proposal.content.title, proposal.content.reason) == (None, "нашлась причина")
    updated = await accept(client)
    assert (updated.revision, "symptoms" in updated.sections) == (2, False)


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"revision": 7, "cause": "x"}, "Страница изменилась"),
        ({}, "ничего не меняет"),
        ({"problem": SOLUTION["problem"]}, "ничего не меняет"),
        ({"solution": " "}, "«Решение» не заполнено"),
        ({"cause": "я" * 2001}, "«Причина»"),
        ({"id": "proposal:1", "cause": "x"}, "Неверный id"),
        ({"id": f"document:{uuid.UUID(int=0)}", "cause": "x"}, "Неверный id"),
        ({"id": f"solution:{uuid.UUID(int=0)}", "cause": "x"}, "Страница не найдена"),
    ],
)
async def test_bad_update_creates_nothing(make_client, change, message):
    client = await make_client()
    await call(client, "save_solution", **SOLUTION)
    page = await accept(client)
    target = {"id": f"solution:{page.id}", "revision": 1, "reason": "правка"}
    text = await call(client, "update_solution", **(target | change))
    assert text.startswith("ОШИБКА: ") and message in text and "Error executing" not in text
    assert await client.app.state.knowledge.proposals() == []


@pytest.mark.parametrize("change", [{"title": " "}, {"solution": ""}, {"problem": "я" * 2001}])
async def test_bad_solution_creates_nothing(make_client, change):
    client = await make_client()
    text = await call(client, "save_solution", **(SOLUTION | change))
    assert text.startswith("ОШИБКА: «")
    assert await client.app.state.knowledge.proposals() == []


async def test_secret_is_named_but_not_repeated(make_client, capsys):
    from loguru import logger

    lines: list[str] = []
    client = await make_client()
    logger.add(lines.append, level="DEBUG")
    text = await call(client, "save_solution", **(SOLUTION | {"solution": f"export KEY={KEY}"}))
    assert "похожее на секрет" in text and "«Решение»" in text
    page = await accept(client)
    await call(client, "search_knowledge", query="docker logon")
    await call(client, "read_solution", id=f"solution:{page.id}")
    log = "".join(lines) + capsys.readouterr().err
    assert "save_solution" in log and "read_solution" in log
    for private in (KEY, "logon", SOLUTION["title"]):
        assert private not in log
    assert KEY not in text


async def test_secret_in_title_is_named(make_client):
    client = await make_client()
    text = await call(client, "save_solution", **(SOLUTION | {"title": f"Ключ {KEY}"}))
    assert "похожее на секрет" in text and "«Название»" in text
    assert KEY not in text


async def test_repeat_returns_the_same_proposal(make_client):
    client = await make_client()
    first = await call(client, "save_solution", **SOLUTION)
    assert await call(client, "save_solution", **SOLUTION) == first
    assert len(await client.app.state.knowledge.proposals()) == 1
