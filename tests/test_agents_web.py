"""Инструмент агентов `search_web`: за выключателем и только по настроенному поиску (этап 19)."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx2
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent

from ai_gateway.errors import database_unavailable
from tests.conftest import GatewayClient
from tests.fakes import FakeInternet, web_hit

LONG = "PostgreSQL 19 вышел осенью и принёс новое хранение строк. " * 20


@asynccontextmanager
async def agent(gateway: GatewayClient) -> AsyncIterator[Client]:
    transport = httpx2.ASGITransport(app=gateway.app)
    async with (
        httpx2.AsyncClient(transport=transport) as http,
        Client(streamable_http_client("http://gw/mcp", http_client=http)) as client,
    ):
        yield client


async def names(client: Client) -> set[str]:
    return {tool.name for tool in (await client.list_tools()).tools}


async def call(client: Client, **args: object) -> tuple[str, bool]:
    result = await client.call_tool("search_web", args)
    (content,) = result.content
    assert isinstance(content, TextContent)
    return content.text, bool(result.is_error)


async def test_closed_until_allowed(make_client):
    net = FakeInternet()
    gateway = await make_client(internet=net)
    async with agent(gateway) as client:
        assert "search_web" not in await names(client)
        assert "search_archive" in await names(client)
        text, failed = await call(client, query="postgres")
        assert failed and "Подключение" in text
        assert net.asked == []
        await gateway.put("/api/web/agents", json={"allowed": True})
        assert "search_web" in await names(client)


async def test_answer(make_client):
    net = FakeInternet()
    net.results["postgres 19"] = [
        web_hit("https://site.example/news", "PostgreSQL 19", date="2026-11-19"),
        web_hit("https://closed.example/", "Закрытая", "Только описание страницы"),
        web_hit("https://third.example/"),
        web_hit("https://fourth.example/"),
    ]
    net.page("site.example", LONG)
    gateway = await make_client(internet=net)
    await gateway.put("/api/web/agents", json={"allowed": True})
    async with agent(gateway) as client:
        text, failed = await call(client, query=" postgres 19 ")
        assert not failed
        assert "[1] PostgreSQL 19\nhttps://site.example/news\nДата: 2026-11-19" in text
        assert "PostgreSQL 19 вышел осенью" in text
        assert "https://closed.example/\nСтраница не открылась" in text
        assert "third.example" in text and "fourth.example" not in text
        text, _ = await call(client, query="postgres 19", limit=1)
        assert "closed.example" not in text
        text, failed = await call(client, query="пусто")
        assert failed and "ничего не нашлось" in text
        _, failed = await call(client, query="   ")
        assert failed


async def test_not_configured(make_client):
    gateway = await make_client()
    await gateway.put("/api/web/agents", json={"allowed": True})
    async with agent(gateway) as client:
        assert "search_web" not in await names(client)


async def test_database_failure_hides_only_this_tool(make_client, monkeypatch):
    gateway = await make_client(internet=FakeInternet())

    async def broken() -> bool:
        raise database_unavailable()

    monkeypatch.setattr(gateway.app.state.web_access, "get", broken)
    async with agent(gateway) as client:
        assert "search_archive" in await names(client)
        assert "search_web" not in await names(client)
