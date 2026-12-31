"""Проекты: материалы одной темы в одном месте (этап 16)."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from ai_gateway.conversations import (
    ChatSettings,
    SearchLink,
    SqlConversationStore,
    TranscriptionLink,
    UserMessage,
)
from ai_gateway.db.engine import make_sessions
from ai_gateway.documents import SqlDocumentStore
from ai_gateway.projects import ProjectFields, SqlProjectStore
from ai_gateway.search.store import SqlSearchStore
from ai_gateway.store import SqlTranscriptionStore
from tests.conftest import GatewayClient
from tests.fakes import (
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryProjectStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    make_result,
    new_transcription,
)

SETTINGS = ChatSettings("m", "", None, None, None)


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest) -> Any:
    if request.param == "sql":
        sessions = make_sessions(request.getfixturevalue("pg_engine"))
        return (
            SqlProjectStore(sessions),
            SqlTranscriptionStore(sessions),
            SqlDocumentStore(sessions),
            SqlConversationStore(sessions),
        )
    records, documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
    conversations = InMemoryConversationStore(documents=documents, transcriptions=records)
    records.conversations = documents.conversations = conversations
    search = InMemorySearchStore(records, documents, conversations)
    return InMemoryProjectStore(search), records, documents, conversations


async def test_projects_are_created_changed_and_listed_by_name(stores):
    projects, *_ = stores
    site = await projects.create(ProjectFields("Сайт", "Фигма, Анна", "Отвечай коротко", "gemma"))
    app = await projects.create(ProjectFields("альфа"))
    assert (app.fields, app.items) == (ProjectFields("альфа", "", "", None), [])
    assert [p.fields.name for p in await projects.all_projects()] == ["альфа", "Сайт"]

    changed = await projects.update(site.id, {"name": "Лендинг", "model": None})
    assert changed is not None
    assert changed.fields == ProjectFields("Лендинг", "Фигма, Анна", "Отвечай коротко", None)
    assert changed == (await projects.all_projects())[1]
    assert await projects.update(site.id, {}) == changed
    assert await projects.update(uuid.uuid4(), {"name": "Нет"}) is None


async def test_material_belongs_to_one_project(stores):
    projects, _, documents, _ = stores
    first = await projects.create(ProjectFields("Первый"))
    second = await projects.create(ProjectFields("Второй"))
    document = await documents.create("План", "a.md", "markdown", "текст")
    item = ("document", document.meta.id)

    assert await projects.move([item], first.id) == 1
    assert await projects.move([item], first.id) == 1
    assert await projects.move([item], second.id) == 1
    assert {p.fields.name: p.items for p in await projects.all_projects()} == {
        "Первый": [],
        "Второй": [item],
    }
    # перенос не меняет сам материал
    assert (await documents.get(document.meta.id)).meta == document.meta

    assert await projects.move([item], None) == 1
    assert all(p.items == [] for p in await projects.all_projects())


async def test_what_can_be_in_a_project(stores):
    projects, records, documents, conversations = stores
    project = await projects.create(ProjectFields("Сайт"))
    waiting = new_transcription("В очереди")
    await records.create(waiting)
    document = await documents.create("План", "a.md", "markdown", "текст")
    dialog = await conversations.create("Чат", SETTINGS, [UserMessage("привет", ())])
    answer = await conversations.create("Ответ", SETTINGS, [], search=SearchLink("фрагменты", ()))
    question = await conversations.create(
        "Вопрос", SETTINGS, [], transcription=TranscriptionLink(waiting.id, "расшифровка")
    )
    items = [
        ("transcription", waiting.id),
        ("document", document.meta.id),
        ("conversation", dialog.meta.id),
        ("conversation", answer.meta.id),
    ]
    # вопрос к записи идёт за записью, чужой id — не материал
    extra = [("conversation", question.meta.id), ("document", uuid.uuid4())]
    assert await projects.move([*items, *extra], project.id) == 4

    materials = await projects.materials()
    assert {(m.kind, m.id, m.title, m.answer, m.project) for m in materials} == {
        ("transcription", waiting.id, "В очереди", False, project.id),
        ("document", document.meta.id, "План", False, project.id),
        ("conversation", dialog.meta.id, "Чат", False, project.id),
        ("conversation", answer.meta.id, "Ответ", True, project.id),
    }
    dates = [m.created_at for m in materials]
    assert dates == sorted(dates, reverse=True)
    [listed] = await projects.all_projects()
    assert set(listed.items) == set(items)

    await documents.delete(document.meta.id)
    [listed] = await projects.all_projects()
    assert ("document", document.meta.id) not in listed.items


async def test_deleted_project_leaves_materials(stores):
    projects, _, documents, _ = stores
    project = await projects.create(ProjectFields("Сайт"))
    document = await documents.create("План", "a.md", "markdown", "текст")
    await projects.move([("document", document.meta.id)], project.id)
    assert await projects.delete(project.id)
    assert not await projects.delete(project.id)
    assert await documents.get(document.meta.id) is not None
    assert [m.project for m in await projects.materials()] == [None]


async def test_move_to_unknown_project(stores):
    projects, _, documents, _ = stores
    document = await documents.create("План", "a.md", "markdown", "текст")
    assert await projects.move([("document", document.meta.id)], uuid.uuid4()) is None
    assert await projects.sources(uuid.uuid4()) is None


# --- API -----------------------------------------------------------------------------------


async def make_project(client: GatewayClient, name: str = "Сайт", **fields: object) -> Any:
    response = await client.post("/api/projects", json={"name": name} | fields)
    assert response.status_code == 201, response.text
    return response.json()


async def test_project_crud(make_client):
    client = await make_client()
    created = await make_project(client, "  Сайт ", hint=" Анна, Фигма ")
    assert created | {"id": "", "created_at": ""} == {
        "id": "",
        "created_at": "",
        "name": "Сайт",
        "hint": "Анна, Фигма",
        "instructions": "",
        "model": None,
        "items": [],
    }
    url = f"/api/projects/{created['id']}"
    changed = await client.patch(url, json={"model": "gemma", "instructions": "Кратко"})
    assert changed.json() == created | {"model": "gemma", "instructions": "Кратко"}
    cleared = await client.patch(url, json={"model": None})
    assert cleared.json()["model"] is None
    assert (await client.get("/api/projects")).json() == {"data": [cleared.json()]}

    assert (await client.delete(url)).status_code == 204
    for response in (await client.delete(url), await client.patch(url, json={"name": "a"})):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "project_not_found"
    missing = await client.patch("/api/projects/not-an-id", json={"name": "a"})
    assert missing.status_code == 404


@pytest.mark.parametrize(
    ("fields", "param"),
    [
        ({"name": " "}, "name"),
        ({"name": "я" * 201}, "name"),
        ({"name": "a\x00"}, "name"),
        ({"hint": "я" * 401}, "hint"),
        ({"instructions": "я" * 2001}, "instructions"),
        ({"model": ""}, "model"),
    ],
)
async def test_project_fields_are_checked(make_client, fields, param):
    client = await make_client()
    project = await make_project(client)
    for response in (
        await client.post("/api/projects", json={"name": "a"} | fields),
        await client.patch(f"/api/projects/{project['id']}", json=fields),
    ):
        assert response.status_code == 400
        assert response.json()["error"]["param"] == param


async def test_name_cannot_be_cleared(make_client):
    client = await make_client()
    project = await make_project(client)
    response = await client.patch(f"/api/projects/{project['id']}", json={"name": None})
    assert response.status_code == 400


async def test_materials_are_moved(make_client):
    client = await make_client()
    project = await make_project(client)
    document = await client.documents.create("План", "a.md", "markdown", "текст")
    ref = {"kind": "document", "id": str(document.meta.id)}
    url = "/api/projects/materials"
    moved = await client.put(url, json={"items": [ref], "project": project["id"]})
    assert moved.json() == {"updated": 1}
    [listed] = (await client.get("/api/projects")).json()["data"]
    assert listed["items"] == [ref]
    [material] = (await client.get(url)).json()["data"]
    assert material == ref | {
        "title": "План",
        "created_at": document.meta.created_at.isoformat(),
        "answer": False,
        "project": project["id"],
    }
    lost = await client.put(url, json={"items": [ref], "project": str(uuid.uuid4())})
    assert (lost.status_code, lost.json()["error"]["code"]) == (404, "project_not_found")
    await client.put(url, json={"items": [ref], "project": None})
    [listed] = (await client.get("/api/projects")).json()["data"]
    assert listed["items"] == []


async def test_search_inside_a_project(make_client):
    client = await make_client()
    project = await make_project(client)
    inside = await client.documents.create("Сайт", "a.md", "markdown", "Запуск в марте.")
    await client.documents.create("Дом", "b.md", "markdown", "Запуск котла.")
    new = new_transcription()
    await client.store.create(new)
    await client.store.finish(new.id, make_result("запуск проекта"), None, None)
    while await client.app.state.indexer.step():
        pass
    items = [{"kind": "document", "id": str(inside.meta.id)}]
    await client.put("/api/projects/materials", json={"items": items, "project": project["id"]})

    async def found(**extra: object) -> set[str]:
        response = await client.post("/api/search", json={"query": "запуск"} | extra)
        assert response.status_code == 200, response.text
        return {hit["id"] for hit in response.json()["data"]}

    assert len(await found()) == 3
    assert await found(project=project["id"]) == {str(inside.meta.id)}
    assert await found(project=project["id"], kinds=["transcription"]) == set()
    empty = await make_project(client, "Пустой")
    assert await found(project=empty["id"]) == set()
    lost = await client.post("/api/search", json={"query": "a", "project": str(uuid.uuid4())})
    assert (lost.status_code, lost.json()["error"]["code"]) == (404, "project_not_found")


@pytest.mark.postgres
async def test_sql_sources_follow_the_project(pg_engine):
    sessions = make_sessions(pg_engine)
    projects, documents = SqlProjectStore(sessions), SqlDocumentStore(sessions)
    search = SqlSearchStore(sessions)
    project = await projects.create(ProjectFields("Сайт"))
    ids = [(await documents.create(t, "a.md", "markdown", t)).meta.id for t in ("a", "b")]
    now = datetime.now(UTC) + timedelta(minutes=5)
    for source in await search.stale(model=None, quiet_before=now, retry_before=now, limit=10):
        assert await search.replace(source, model=None, chunks=[], vectors=None, at=now)
    assert await projects.sources(project.id) == set()
    await projects.move([("document", ids[0])], project.id)
    sources = await projects.sources(project.id)
    assert sources is not None and len(sources) == 1
