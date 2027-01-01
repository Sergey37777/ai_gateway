"""`/api/web…`: поиск в интернете, выключатель для агентов и источники у ответа (этап 19)."""

from typing import Any

import pytest

from ai_gateway.db.engine import make_sessions
from ai_gateway.web_search.access import SqlWebAccessStore
from tests.conftest import MakeClient
from tests.fakes import FakeInternet, web_hit

CONVERSATIONS = "/api/conversations"
SOURCE: dict[str, Any] = {
    "url": "https://site.example/news",
    "title": "Новость",
    "site": "site.example",
    "date": "2026-11-19",
    "text": "Вышел PostgreSQL 19",
    "full": True,
}
WEB = {"queries": ["postgresql 19"], "sources": [SOURCE]}


async def test_search(make_client):
    net = FakeInternet()
    net.results["postgresql 19"] = [web_hit("https://site.example/news", "Новость")]
    client = await make_client(internet=net)
    assert (await client.get("/ui/config")).json()["web_search"] is True
    r = await client.post("/api/web/search", json={"queries": ["  postgresql 19 "]})
    assert r.status_code == 200
    assert r.json() == {
        "sources": [{**SOURCE, "date": None, "text": "описание", "full": False}],
        "found": 1,
    }
    r = await client.post("/api/web/search", json={"queries": ["нет такого"]})
    assert (r.status_code, r.json()["error"]["code"]) == (404, "web_nothing_found")


@pytest.mark.parametrize(
    "queries", [[], ["a", "b", "c", "d", "e"], ["  "], ["x" * 201], ["a\x00b"], "строка", None]
)
async def test_bad_queries(make_client: MakeClient, queries: object) -> None:
    client = await make_client(internet=FakeInternet())
    r = await client.post("/api/web/search", json={"queries": queries})
    assert r.status_code == 400


async def test_disabled(make_client):
    client = await make_client()
    assert (await client.get("/ui/config")).json()["web_search"] is False
    r = await client.post("/api/web/search", json={"queries": ["q"]})
    assert (r.status_code, r.json()["error"]["code"]) == (404, "web_search_disabled")


async def test_agents_switch(make_client):
    client = await make_client(internet=FakeInternet())
    assert (await client.get("/api/web/agents")).json() == {"allowed": False}
    r = await client.put("/api/web/agents", json={"allowed": True})
    assert r.json() == {"allowed": True}
    assert (await client.get("/api/web/agents")).json() == {"allowed": True}
    assert (await client.put("/api/web/agents", json={"allowed": "maybe"})).status_code == 400


async def test_api_key_required(make_client):
    client = await make_client(api_key="secret", internet=FakeInternet())
    assert (await client.post("/api/web/search", json={"queries": ["q"]})).status_code == 401
    assert (await client.put("/api/web/agents", json={"allowed": True})).status_code == 401


def _conversation(web: object, role: str = "assistant") -> dict[str, Any]:
    answer = {"role": "assistant", "text": "Вышел [1]", "status": "done", "web": web}
    question = {"role": "user", "text": "Что нового?", "web": web}
    return {
        "title": "Новости",
        "settings": {"model": "m", "web_search": True},
        "messages": [answer if role == "assistant" else question],
    }


# без `found` — ответы, сохранённые до этапа 19.1
@pytest.mark.parametrize("web", [WEB, {**WEB, "found": 52}])
async def test_sources_are_stored_with_the_answer(
    make_client: MakeClient, web: dict[str, Any]
) -> None:
    client = await make_client()
    created = (await client.post(CONVERSATIONS, json=_conversation(web))).json()
    got = (await client.get(f"{CONVERSATIONS}/{created['id']}")).json()
    assert got["messages"][0]["web"] == web
    assert got["settings"]["web_search"] is True


@pytest.mark.parametrize(
    "web",
    [
        {"queries": ["q"], "sources": [{**SOURCE, "url": "javascript:alert(1)"}]},
        {"queries": ["q"], "sources": [{**SOURCE, "text": "x" * 501}]},
        {"queries": ["q"], "sources": [SOURCE] * 11},
        {"queries": ["q"], "sources": [SOURCE], "found": 0},
        {"queries": ["q"], "sources": [{**SOURCE, "date": "вчера"}]},
        {"queries": ["q"], "sources": []},
        {"queries": [], "sources": [SOURCE]},
    ],
)
async def test_bad_sources(make_client: MakeClient, web: object) -> None:
    client = await make_client()
    assert (await client.post(CONVERSATIONS, json=_conversation(web))).status_code == 400


async def test_question_has_no_sources(make_client):
    client = await make_client()
    assert (await client.post(CONVERSATIONS, json=_conversation(WEB, "user"))).status_code == 400


@pytest.mark.postgres
async def test_switch_in_postgres(pg_engine):
    store = SqlWebAccessStore(make_sessions(pg_engine))
    await store.set(False)
    assert await store.get() is False
    await store.set(True)
    await store.set(True)
    assert await store.get() is True
    await store.set(False)
    assert await store.get() is False
