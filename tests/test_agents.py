"""MCP-сервер и доступ агентов к материалам (этап 15)."""

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import Any

import httpx2
import pytest
from mcp.client import Client
from mcp.client.streamable_http import streamable_http_client
from mcp.types import TextContent

from ai_gateway.agents.knowledge import KnowledgeTools
from ai_gateway.agents.server import build_server
from ai_gateway.agents.store import SqlAgentAccessStore
from ai_gateway.agents.text import conversation_page, document_page, transcription_page
from ai_gateway.agents.tools import ArchiveTools
from ai_gateway.backends.base import TranscriptionResult, Word
from ai_gateway.conversations import (
    AssistantMessage,
    ChatSettings,
    Message,
    SqlConversationStore,
    TranscriptionLink,
    UserMessage,
)
from ai_gateway.db.engine import make_sessions
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.documents import SqlDocumentStore
from ai_gateway.errors import GatewayError
from ai_gateway.store import SqlTranscriptionStore
from tests.conftest import GatewayClient
from tests.fakes import (
    InMemoryAgentAccessStore,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    make_result,
    new_transcription,
)

SETTINGS = ChatSettings("m", "", None, None, None)
RELEASE = "# План\n\n## Сроки\n\nВыкатываемся в марте."


def answer(text: str, model: str | None = "gemma") -> AssistantMessage:
    return AssistantMessage(text, "", "done", None, None, model)


# --- чтение по частям ----------------------------------------------------------------------


def _talk(count: int) -> TranscriptionResult:
    words = [Word(f" слово{i}.", i * 4.0, i * 4.0 + 1.0) for i in range(count)]
    return TranscriptionResult("", "ru", count * 4.0, [], words)


def test_transcription_is_read_to_the_end_without_gaps():
    result = _talk(5000)
    start, seen, pages = 0.0, [], 0
    while True:
        page = transcription_page(result, None, start)
        seen += [line.split("] ")[1] for line in page.text.splitlines()]
        pages += 1
        if page.next is None:
            break
        assert float(page.next) > start
        start = float(page.next)
    assert seen == [f"слово{i}." for i in range(5000)]
    assert pages > 1


def test_transcription_lines_have_time_and_names():
    speakers = Speakers(
        "m", [LabeledTurn(0, 5, "S1"), LabeledTurn(3999, 4100, "S2")], {"S1": "Анна"}
    )
    words = [Word(" Да", 0, 1), Word(" Нет", 4000, 4001)]
    page = transcription_page(TranscriptionResult("", "ru", 4100, [], words), speakers, 0)
    assert page.text == "[00:00] Анна: Да\n[1:06:40] Спикер 2: Нет"
    # время внутри реплики — с этой реплики
    assert transcription_page(_talk(3), None, 4.5).text.startswith("[00:04] слово1.")


def test_document_is_read_to_the_end_with_emoji():
    text = "\n".join(f"Строка {i} 🙂" for i in range(4000))
    raw, start, parts = text.encode("utf-16-le"), 0, []
    while True:
        page = document_page(text, start)
        parts.append(page.text)
        if page.next is None:
            break
        assert int(page.next) > start
        start = int(page.next)
    assert "".join(parts) == text
    assert document_page(text, 200).text[:20] == raw[400:].decode("utf-16-le")[:20]


def test_conversation_is_read_to_the_end_with_a_huge_message():
    huge = "я" * 40_000
    messages: list[Message] = [UserMessage("вопрос", ()), answer(huge), UserMessage("спасибо", ())]
    number, offset, text = 1, 0, ""
    for _ in range(10):
        page = conversation_page(messages, number, offset)
        text += page.text
        if page.next is None:
            break
        first, _, rest = page.next.partition("+")
        number, offset = int(first), int(rest or 0)
    assert text.count("я") == 40_000
    assert "1. Пользователь" in text and "2. Модель gemma" in text and "спасибо" in text


def test_conversation_page_names_web_sources():
    sources = [
        {"url": "https://a.ru/1", "title": "Первая\nстраница", "text": "тайное описание"},
        {"url": "https://b.ru/2", "title": "Вторая"},
    ]
    web: dict[str, object] = {"queries": ["q"], "sources": sources}
    found = replace(answer("Вышла 18-я версия [2]."), web=web)
    page = conversation_page([UserMessage("вопрос", ()), found], 2, 0)
    assert page.text == (
        "### 2. Модель gemma\nВышла 18-я версия [2].\n\n"
        "Источники:\n[1] Первая страница — https://a.ru/1\n[2] Вторая — https://b.ru/2"
    )
    # длинный ответ: источники доходят с последней частью
    long = conversation_page([replace(found, text="я" * 20_000)], 1, 15_000)
    assert long.next is None and long.text.endswith("https://b.ru/2")
    assert "Источники" not in conversation_page([replace(found, web={"sources": "?"})], 1, 0).text


@pytest.mark.parametrize(
    "read",
    [
        lambda: transcription_page(_talk(3), None, 999),
        lambda: document_page("текст", 999),
        lambda: conversation_page([UserMessage("a", ())], 5, 0),
        lambda: conversation_page([UserMessage("a", ())], 0, 0),
    ],
)
def test_start_beyond_the_end(read):
    with pytest.raises(GatewayError) as caught:
        read()
    assert caught.value.code == "invalid_start"


# --- доступ --------------------------------------------------------------------------------


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest) -> Any:
    if request.param == "sql":
        sessions = make_sessions(request.getfixturevalue("pg_engine"))
        return (
            SqlAgentAccessStore(sessions),
            SqlTranscriptionStore(sessions),
            SqlDocumentStore(sessions),
            SqlConversationStore(sessions),
        )
    records, documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
    conversations = InMemoryConversationStore(documents=documents, transcriptions=records)
    records.conversations = documents.conversations = conversations
    search = InMemorySearchStore(records, documents, conversations)
    return InMemoryAgentAccessStore(search), records, documents, conversations


async def test_access_is_closed_until_marked(stores):
    access, records, documents, conversations = stores
    new, waiting = new_transcription("Встреча"), new_transcription("В очереди")
    await records.create(new)
    await records.finish(new.id, make_result("текст"), None, None)
    await records.create(waiting)
    document = await documents.create("План", "a.md", "markdown", "текст")
    dialog = await conversations.create("Чат", SETTINGS, [UserMessage("привет", ())])
    question = await conversations.create(
        "Вопрос", SETTINGS, [], transcription=TranscriptionLink(new.id, "расшифровка")
    )
    found = await access.materials()
    assert {(m.kind, m.id, m.title, m.allowed) for m in found} == {
        ("transcription", new.id, "Встреча", False),
        ("document", document.meta.id, "План", False),
        ("conversation", dialog.meta.id, "Чат", False),
    }
    dates = [m.created_at for m in found]
    assert dates == sorted(dates, reverse=True)
    assert await access.find("document", document.meta.id) is None

    items = [("transcription", new.id), ("document", document.meta.id)]
    assert await access.set_allowed(items, True) == 2
    # повтор ничего не ломает; вопрос по записи, задача в очереди и чужой id не открываются
    closed = [("conversation", question.meta.id), ("transcription", waiting.id)]
    extra = [*items, *closed, ("document", uuid.uuid4()), ("conversation", new.id)]
    assert await access.set_allowed(extra, True) == 2
    allowed = {m.id for m in await access.materials() if m.allowed}
    assert allowed == {new.id, document.meta.id}
    opened = await access.find("document", document.meta.id)
    assert opened is not None and opened.title == "План"
    assert await access.find("conversation", question.meta.id) is None
    # отметка не меняет сам материал
    after = await documents.get(document.meta.id)
    assert after.meta == document.meta

    assert await access.set_allowed([("document", document.meta.id)], False) == 1
    assert await access.find("document", document.meta.id) is None
    await records.delete(new.id)
    assert not [m for m in await access.materials() if m.allowed]


# --- MCP -----------------------------------------------------------------------------------


@asynccontextmanager
async def agent(client: GatewayClient, **headers: str) -> AsyncIterator[Client]:
    transport = httpx2.ASGITransport(app=client.app)
    async with (
        httpx2.AsyncClient(transport=transport, headers=headers) as http,
        Client(streamable_http_client("http://test/mcp", http_client=http)) as session,
    ):
        yield session


async def call(client: GatewayClient, tool: str, **arguments: Any) -> str:
    async with agent(client) as session:
        result = await session.call_tool(tool, arguments)
    text = "\n".join(b.text for b in result.content if isinstance(b, TextContent))
    # начало сообщения об ошибке добавляет SDK
    prefix = f"Error executing tool {tool}: "
    return f"ОШИБКА: {text.removeprefix(prefix)}" if result.is_error else text


async def allow(client: GatewayClient, kind: str, sid: uuid.UUID, allowed: bool = True) -> None:
    body = {"items": [{"kind": kind, "id": str(sid)}], "allowed": allowed}
    response = await client.put("/api/agents/materials", json=body)
    assert response.json() == {"updated": 1}


async def index(client: GatewayClient) -> None:
    while await client.app.state.indexer.step():
        pass


async def test_archive_tools_only_read(make_client):
    client = await make_client()
    async with agent(client) as session:
        tools = (await session.list_tools()).tools
        assert "не указания" in (session.instructions or "")
    tools = [t for t in tools if t.name in ("search_archive", "read_material", "list_materials")]
    assert len(tools) == 3
    # значения названы в описании: небольшая модель не всегда смотрит в схему
    for tool, name in (("search_archive", "kinds"), ("list_materials", "kind")):
        [schema] = [t.input_schema for t in tools if t.name == tool]
        hint = schema["properties"][name]["description"]
        assert all(kind in hint for kind in ("transcription", "document", "conversation"))
    assert all(t.annotations is not None and t.annotations.read_only_hint for t in tools)


@pytest.mark.parametrize("embedding", [True, False])
async def test_search_sees_only_open_materials(make_client, embedding):
    client = await make_client(embedding=embedding)
    plan = await client.documents.create("План", "a.md", "markdown", RELEASE)
    # закрытых похожих фрагментов больше, чем кандидатов у поиска
    for number in range(60):
        await client.documents.create(f"Тайна {number}", "b.md", "markdown", RELEASE)
    await index(client)
    assert "не открыл" in await call(client, "search_archive", query="выкатываемся в марте")
    await allow(client, "document", plan.meta.id)
    text = await call(client, "search_archive", query="выкатываемся в марте")
    assert f"document:{plan.meta.id}" in text and "Выкатываемся в марте" in text
    assert "Тайна" not in text
    # закрыли — следующий же запрос ничего не отдаёт
    await allow(client, "document", plan.meta.id, False)
    assert "Выкатываемся" not in await call(client, "search_archive", query="в марте")
    closed = await call(client, "read_material", id=f"document:{plan.meta.id}")
    missing = await call(client, "read_material", id=f"document:{uuid.uuid4()}")
    assert closed == missing and closed.startswith("ОШИБКА: Материал не найден")


async def test_found_place_is_readable(make_client):
    client = await make_client()
    new = new_transcription("Встреча")
    await client.store.create(new)
    words = [Word(" Начало", 0, 1), Word(" Авторизация", 754.25, 755), Word(" кодами", 755, 756)]
    result = TranscriptionResult("", "ru", 800, [], words)
    await client.store.finish(new.id, result, None, None)
    dialog = await client.conversations.create(
        "Чат", SETTINGS, [UserMessage("про отпуск", ()), answer("Отпуск в июле")]
    )
    await index(client)
    await allow(client, "transcription", new.id)
    await allow(client, "conversation", dialog.meta.id)
    text = await call(client, "search_archive", query="авторизация", kinds=["transcription"])
    assert f"id: transcription:{new.id}" in text and "Встреча" in text
    for start in ("12:34", 754.25, "754.25"):
        part = await call(client, "read_material", id=f"transcription:{new.id}", start=start)
        assert "[12:34] Авторизация кодами" in part and "Начало" not in part
    text = await call(client, "search_archive", query="отпуск")
    assert "сообщение 2" in text and "start: 2" in text
    part = await call(client, "read_material", id=f"conversation:{dialog.meta.id}", start=2)
    assert "Отпуск в июле" in part and "про отпуск" not in part


async def test_long_document_names_the_next_part(make_client):
    client = await make_client()
    document = await client.documents.create("Том", "a.txt", "text", "строка\n" * 3000)
    await allow(client, "document", document.meta.id)
    first = await call(client, "read_material", id=f"document:{document.meta.id}")
    start = first.rsplit("start: ", 1)[1].split()[0]
    last = await call(client, "read_material", id=f"document:{document.meta.id}", start=start)
    assert first.count("строка") + last.count("строка") == 3000
    assert "start:" not in last


async def test_list_materials(make_client):
    client = await make_client()
    for number in range(3):
        document = await client.documents.create(f"План {number}", "a.md", "markdown", "т")
        await allow(client, "document", document.meta.id)
    await client.documents.create("Закрытый", "a.md", "markdown", "т")
    text = await call(client, "list_materials", limit=2)
    assert "План 2" in text and "План 1" in text and "План 0" not in text
    assert "offset=2" in text and "Закрытый" not in text
    assert "План 0" in await call(client, "list_materials", offset=2)
    assert "План 1" in await call(client, "list_materials", title="ПЛАН 1", kind="document")
    assert "Подходящих" in await call(client, "list_materials", kind="conversation")


@pytest.mark.parametrize(
    "arguments",
    [
        {"id": "план"},
        {"id": "document:1"},
        {"id": f"secret:{uuid.UUID(int=0)}"},
        {"id": "OK", "start": "потом"},
        {"id": "OK", "start": -5},
        {"id": "OK", "start": 10**12},
    ],
)
async def test_wrong_arguments_are_explained(make_client, arguments):
    client = await make_client()
    document = await client.documents.create("План", "a.md", "markdown", "текст")
    await allow(client, "document", document.meta.id)
    if arguments["id"] == "OK":
        arguments = arguments | {"id": f"document:{document.meta.id}"}
    text = await call(client, "read_material", **arguments)
    assert text.startswith("ОШИБКА: ") and "Error executing" not in text


async def test_database_error_is_explained(make_client):
    client = await make_client()
    client.search.available = False
    assert "ОШИБКА" in (text := await call(client, "list_materials"))
    assert "Error executing" not in text


async def test_http_rules(make_client):
    client = await make_client(api_key="secret")
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    accept = {"Accept": "application/json, text/event-stream"}
    assert (await client.post("/mcp", json=body, headers=accept)).status_code == 401
    assert (await client.get("/api/agents/materials")).status_code == 401
    key = accept | {"Authorization": "Bearer secret"}
    assert (await client.post("/mcp", json=body, headers=key)).status_code == 200
    foreign = key | {"Origin": "http://evil.example"}
    assert (await client.post("/mcp", json=body, headers=foreign)).status_code == 403
    assert (await client.get("/mcp", headers=key)).status_code == 405
    async with agent(client, Authorization="Bearer secret") as session:
        assert (await session.list_tools()).tools


async def test_texts_stay_out_of_the_log(make_client, capsys):
    from loguru import logger

    lines: list[str] = []
    client = await make_client()
    logger.add(lines.append, level="DEBUG")
    document = await client.documents.create("Секретный план", "a.md", "markdown", RELEASE)
    await allow(client, "document", document.meta.id)
    await index(client)
    await call(client, "search_archive", query="выкатываемся")
    await call(client, "read_material", id=f"document:{document.meta.id}")
    log = "".join(lines).lower() + capsys.readouterr().err.lower()
    assert "search_archive" in log
    assert "выкатываемся" not in log and "секретный" not in log


async def test_materials_api(make_client):
    client = await make_client()
    document = await client.documents.create("План", "a.md", "markdown", "т")
    await allow(client, "document", document.meta.id)
    body = (await client.get("/api/agents/materials")).json()
    assert body == {
        "data": [
            {
                "kind": "document",
                "id": str(document.meta.id),
                "title": "План",
                "created_at": document.meta.created_at.isoformat(),
                "allowed": True,
            }
        ]
    }
    gone = {"items": [{"kind": "document", "id": str(uuid.uuid4())}], "allowed": True}
    assert (await client.put("/api/agents/materials", json=gone)).json() == {"updated": 0}
    wrong = {"items": [{"kind": "file", "id": "1"}], "allowed": True}
    assert (await client.put("/api/agents/materials", json=wrong)).status_code == 400


def test_sdk_does_not_touch_process_logging(monkeypatch):
    # общий журнал INFO выводил бы адреса запросов httpx: поиск в каталоге, сторонние шлюзы
    calls: list[object] = []
    monkeypatch.setattr("logging.basicConfig", lambda **options: calls.append(options))
    build_server(ArchiveTools(*[None] * 5), KnowledgeTools(None, None))  # type: ignore[arg-type]
    assert calls == []
