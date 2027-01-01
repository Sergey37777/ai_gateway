"""Принятые страницы базы знаний в поиске, проектах и ответах по архиву (этап 18)."""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from ai_gateway.agents.store import SqlAgentAccessStore
from ai_gateway.conversations import ChatSettings, SearchLink, SqlConversationStore
from ai_gateway.db.engine import make_sessions
from ai_gateway.documents import SqlDocumentStore
from ai_gateway.knowledge import NewProposal, Page, Sections, SqlKnowledgeStore, render
from ai_gateway.projects import ProjectFields, SqlProjectStore
from ai_gateway.search.chunks import document_chunks
from ai_gateway.search.indexer import Indexer
from ai_gateway.search.pages import find_pages
from ai_gateway.search.service import SearchService
from ai_gateway.search.store import SqlSearchStore
from ai_gateway.store import SqlTranscriptionStore
from tests.conftest import GatewayClient
from tests.fakes import (
    InMemoryAgentAccessStore,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryKnowledgeStore,
    InMemoryProjectStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
)

BASE: Sections = {
    "problem": "Docker из SSH не видит учётные данные",
    "solution": "Задать отдельный DOCKER_CONFIG",
}


@dataclass
class Rig:
    """Все хранилища одной базы и индексатор без модели."""

    records: Any
    documents: Any
    conversations: Any
    search: Any
    projects: Any
    knowledge: Any
    access: Any

    def __post_init__(self) -> None:
        embedder: Any = None
        self.service = SearchService(self.search, embedder, None)
        self.indexer = Indexer(
            self.search,
            self.records,
            self.documents,
            self.conversations,
            embedder,
            None,
            knowledge=self.knowledge,
        )

    async def page(
        self, title: str = "Вход из SSH", sections: Sections = BASE, project: Any = None
    ) -> Page:
        new = NewProposal(None, None, title, sections, "Claude", "")
        proposal = await self.knowledge.propose(new)
        page = await self.knowledge.accept(proposal.id, None, title, sections, project)
        assert isinstance(page, Page)
        return page

    async def index(self) -> int:
        steps = 0
        while await self.indexer.step():
            steps += 1
            assert steps < 50, "индексатор ходит по кругу"
        return steps


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def rig(request: pytest.FixtureRequest) -> Rig:
    if request.param == "sql":
        s = make_sessions(request.getfixturevalue("pg_engine"))
        return Rig(
            SqlTranscriptionStore(s),
            SqlDocumentStore(s),
            SqlConversationStore(s),
            SqlSearchStore(s),
            SqlProjectStore(s),
            SqlKnowledgeStore(s),
            SqlAgentAccessStore(s),
        )
    records, documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
    conversations = InMemoryConversationStore(documents=documents, transcriptions=records)
    search = InMemorySearchStore(records, documents, conversations)
    projects = InMemoryProjectStore(search)
    knowledge = InMemoryKnowledgeStore(projects)
    access = InMemoryAgentAccessStore(search)
    return Rig(records, documents, conversations, search, projects, knowledge, access)


async def test_accepted_page_is_indexed_at_once(rig):
    await rig.knowledge.propose(NewProposal(None, None, "Ждёт", BASE, "", ""))
    page = await rig.page()
    assert not await rig.search.is_current("knowledge", page.id)
    # без минутного ожидания, как у документов; предложение в индекс не попадает
    assert await rig.index() == 1
    assert await rig.search.is_current("knowledge", page.id)
    assert (await rig.indexer.status()).total == 1

    [hit] = (await rig.service.search("учётные", None, 5)).hits
    [chunk, *_] = document_chunks(page.title, "markdown", render(page.title, page.sections))
    assert (hit.found.kind, hit.found.id, hit.found.title) == ("knowledge", page.id, page.title)
    assert hit.found.created_at == page.created_at
    assert hit.found.chunk.text == chunk.text

    await rig.knowledge.save(page.id, 1, page.title, BASE | {"cause": "хранилище wincred"})
    assert not await rig.search.is_current("knowledge", page.id)
    assert await rig.index() == 1
    assert (await rig.service.search("wincred", ["knowledge"], 5)).hits
    assert not (await rig.service.search("wincred", ["document"], 5)).hits

    # проект страницы текста не меняет
    project = await rig.projects.create(ProjectFields("Портал"))
    await rig.knowledge.set_project(page.id, project.id)
    assert await rig.index() == 0
    await rig.knowledge.delete(page.id)
    assert not (await rig.service.search("wincred", None, 5)).hits
    assert not await rig.search.is_current("knowledge", page.id)


async def test_project_search_includes_its_pages(rig):
    site = await rig.projects.create(ProjectFields("Сайт"))
    empty = await rig.projects.create(ProjectFields("Пустой"))
    page = await rig.page(project=site.id)
    await rig.page("Чужая")
    await rig.index()
    sources = await rig.projects.sources(site.id)
    hits = (await rig.service.search("учётные", None, 5, sources)).hits
    assert {hit.found.id for hit in hits} == {page.id}
    assert await rig.projects.sources(empty.id) == set()


async def test_pages_are_not_materials(rig):
    await rig.page()
    await rig.index()
    assert await rig.projects.materials() == []
    assert await rig.access.materials() == []
    assert await rig.access.sources() == set()


async def test_answer_knows_whether_its_page_is_alive(rig):
    page = await rig.page()
    sources: tuple[dict[str, object], ...] = ({"kind": "knowledge", "id": str(page.id)},)
    asked = await rig.conversations.create(
        "Как войти", ChatSettings("m", "", None, None, None), [], search=SearchLink("к", sources)
    )
    assert (await rig.conversations.get(asked.meta.id)).deleted == frozenset()
    await rig.knowledge.delete(page.id)
    assert (await rig.conversations.get(asked.meta.id)).deleted == frozenset({page.id})


async def test_find_pages_returns_each_page_once(rig):
    long = BASE | {"symptoms": "учётные данные недоступны. " * 90}
    first = await rig.page("Учётные данные Docker", long)
    second = await rig.page("Другая страница")
    await rig.documents.create("Док", "a.md", "markdown", "учётные данные")
    rig.indexer._now = lambda: datetime.now(UTC) + timedelta(hours=1)
    await rig.index()
    found = await find_pages(rig.service, rig.knowledge, "учётные данные docker", 5)
    assert sorted(p.title for p in found) == ["Другая страница", "Учётные данные Docker"]
    assert {p.id for p in found} == {first.id, second.id}
    assert len(await find_pages(rig.service, rig.knowledge, "учётные данные", 1)) == 1
    assert await find_pages(rig.service, rig.knowledge, "трактор", 5) == []


async def test_api_keeps_pages_out_of_materials(make_client):
    client: GatewayClient = await make_client()
    ref = {"kind": "knowledge", "id": str(uuid.uuid4())}
    for path, body in (
        ("/api/agents/materials", {"items": [ref], "allowed": True}),
        ("/api/projects/materials", {"items": [ref], "project": None}),
    ):
        assert (await client.put(path, json=body)).status_code == 400
    found = await client.post("/api/search", json={"query": "а", "kinds": ["knowledge"]})
    assert (found.status_code, found.json()["data"]) == (200, [])
