"""База знаний: страницы, версии и предложения (этап 18)."""

import asyncio
import uuid
from dataclasses import replace
from typing import Any

import pytest
from sqlalchemy import text

from ai_gateway.db.engine import make_sessions
from ai_gateway.errors import GatewayError
from ai_gateway.knowledge import (
    MAX_PENDING,
    NewProposal,
    Page,
    Sections,
    SqlKnowledgeStore,
    clean_changes,
    clean_title,
    merge,
    render,
)
from ai_gateway.projects import ProjectFields, SqlProjectStore
from ai_gateway.secrets_check import find_secrets
from tests.fakes import InMemoryKnowledgeStore, InMemoryProjectStore, empty_search_store

BASE: Sections = {"problem": "Docker не видит вход", "solution": "1. Задать DOCKER_CONFIG"}


# --- поля страницы --------------------------------------------------------------------------


def test_render_keeps_order_and_skips_empty():
    changes = clean_changes({"solution": " Шаг\n", "problem": "Беда", "symptoms": ""})
    page = merge("Docker из SSH", {}, changes)
    assert list(page) == ["problem", "solution"]
    assert render("Docker из SSH", page) == (
        "# Docker из SSH\n\n## Проблема\n\nБеда\n\n## Решение\n\nШаг\n"
    )


def test_merge_replaces_and_clears():
    assert merge("t", BASE | {"cause": "x"}, {"cause": "", "solution": "2"}) == {
        "problem": "Docker не видит вход",
        "solution": "2",
    }


@pytest.mark.parametrize("field", ["problem", "solution"])
def test_required_cannot_be_cleared(field):
    with pytest.raises(GatewayError) as caught:
        merge("t", BASE, clean_changes({field: "  "}))
    assert (caught.value.status_code, caught.value.param) == (400, field)


@pytest.mark.parametrize("bad", ["a\x00b", "a\ud800b"])
def test_text_postgres_cannot_store(bad):
    for call in (lambda: clean_title(bad), lambda: clean_changes({"cause": bad})):
        with pytest.raises(GatewayError) as caught:
            call()
        assert caught.value.status_code == 400


def test_limits():
    assert clean_title(" я ") == "я"
    clean_changes({"solution": "я" * 8000})
    with pytest.raises(GatewayError) as caught:
        clean_changes({"solution": "я" * 8001})
    assert caught.value.param == "solution"
    assert "яя" not in caught.value.message
    for title in ("", "  ", "я" * 201):
        with pytest.raises(GatewayError):
            clean_title(title)
    big: Sections = {
        "problem": "я" * 2000,
        "symptoms": "я" * 3000,
        "cause": "я" * 2000,
        "solution": "я" * 5000,
    }
    merge("t", {}, big)
    # само дополнение в пределах, вместе со страницей — нет
    with pytest.raises(GatewayError):
        merge("t", big, {"failed_attempts": "я" * 3000})


# --- похожее на секреты ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "-----BEGIN OPENSSH PRIVATE KEY-----",
        "sk-ant-api03-" + "a1B2" * 8,
        "ghp_" + "a1B2" * 9,
        "AKIAABCDEFGHIJKLMNOP",
        "Authorization: Bearer " + "a1B2" * 6,
        "password=Qwerty123!",
        'POSTGRES_PASSWORD: "Qwerty123"',
        "postgres://user:Qwerty123@host/db",
    ],
)
def test_secrets_are_noticed(text):
    sections: Sections = {"problem": "текст", "solution": f"до {text} после"}
    assert find_secrets("Название", sections) == ["solution"]
    assert find_secrets(f"до {text}", {"problem": "текст"}) == ["title"]


@pytest.mark.parametrize(
    "text",
    [
        "password=$POSTGRES_PASSWORD",
        "password=<ваш пароль>",
        "Bearer ${AIGW_API_KEY}",
        "{env:AIGW_API_KEY}",
        "postgres://user:$PASS@host/db",
        "http://localhost:8000/health",
        "Поменяйте пароль: он хранится в secrets",
        "password=***",
        "risk-assessment-of-the-long-hyphenated-name",
    ],
)
def test_ordinary_text_is_not_a_secret(text):
    assert find_secrets(text, {"solution": text}) == []
    assert find_secrets(None, {"solution": text}) == []


# --- хранилище ------------------------------------------------------------------------------

NEW = NewProposal(None, None, "Docker из SSH", BASE, "Claude Opus 5.6, Claude Code", "")


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest) -> Any:
    if request.param == "sql":
        sessions = make_sessions(request.getfixturevalue("pg_engine"))
        return SqlKnowledgeStore(sessions), SqlProjectStore(sessions)
    projects = InMemoryProjectStore(empty_search_store())
    return InMemoryKnowledgeStore(projects), projects


async def accepted(store: Any, title: str = "Docker из SSH", project: Any = None) -> Page:
    proposal = await store.propose(replace(NEW, title=title))
    page = await store.accept(proposal.id, None, title, BASE, project)
    assert isinstance(page, Page)
    return page


def change(page: Page, sections: Sections, reason: str = "уточнение") -> NewProposal:
    return NewProposal(page.id, page.revision, None, sections, "Claude", reason)


async def test_accept_creates_page_with_first_version(stores):
    store, projects = stores
    project = await projects.create(ProjectFields("Портал"))
    proposal = await store.propose(NEW)
    assert (proposal.content, await store.pages()) == (NEW, [])
    assert await store.proposals() == [proposal] == [await store.proposal(proposal.id)]

    fixed = BASE | {"cause": "нет доступа к хранилищу"}
    page = await store.accept(proposal.id, None, "Docker и SSH", fixed, project.id)
    assert (page.title, page.revision, page.project) == ("Docker и SSH", 1, project.id)
    # порядок разделов не зависит от хранилища
    assert list(page.sections.items()) == [
        ("problem", BASE["problem"]),
        ("cause", "нет доступа к хранилищу"),
        ("solution", BASE["solution"]),
    ]
    assert await store.pages() == [page] == [await store.page(page.id)]
    [version] = await store.versions(page.id)
    assert (version.revision, version.title, version.author) == (1, "Docker и SSH", NEW.author)
    assert await store.proposals() == []


async def test_accept_update_keeps_history(stores):
    store, projects = stores
    project = await projects.create(ProjectFields("Портал"))
    page = await accepted(store, project=project.id)
    proposal = await store.propose(change(page, {"cause": "wincred", "problem": ""}))
    # пустой раздел — «очистить»: хранилище его не теряет
    assert (await store.proposal(proposal.id)).content.sections == {
        "problem": "",
        "cause": "wincred",
    }
    updated = await store.accept(proposal.id, 1, page.title, BASE | {"cause": "wincred"}, None)
    assert (updated.revision, updated.project) == (2, project.id)
    assert updated.updated_at >= page.updated_at and updated.created_at == page.created_at
    new, old = await store.versions(page.id)
    assert (new.revision, new.author, new.reason) == (2, "Claude", "уточнение")
    assert (old.revision, old.sections) == (1, BASE)


async def test_accept_conflict(stores):
    store, _ = stores
    page = await accepted(store)
    proposal = await store.propose(change(page, {"cause": "wincred"}))
    await store.save(page.id, 1, "Другое название", BASE)
    for revision in (1, None):
        with pytest.raises(GatewayError) as caught:
            await store.accept(proposal.id, revision, page.title, BASE, None)
        assert (caught.value.status_code, caught.value.code) == (409, "knowledge_conflict")
    assert await store.proposals() == [proposal]
    merged = await store.accept(proposal.id, 2, page.title, BASE | {"cause": "wincred"}, None)
    assert merged.revision == 3


async def test_accept_twice_makes_one_page(stores):
    store, _ = stores
    proposal = await store.propose(NEW)
    done = await asyncio.gather(
        *(store.accept(proposal.id, None, "Docker", BASE, None) for _ in range(2))
    )
    assert sorted(page is None for page in done) == [False, True]
    assert len(await store.pages()) == 1
    assert await store.accept(uuid.uuid4(), None, "Docker", BASE, None) is None


@pytest.mark.postgres
async def test_accept_while_page_is_being_deleted(pg_engine):
    """Страницу удаляют во время принятия дополнения: оба ждут друг друга — взаимная блокировка."""
    store = SqlKnowledgeStore(make_sessions(pg_engine))
    page = await accepted(store)
    proposal = await store.propose(change(page, {"cause": "x"}))
    blocked = text("SELECT count(*) FROM pg_locks WHERE NOT granted")
    async with pg_engine.connect() as watch, pg_engine.begin() as deleting:
        await deleting.execute(
            text("SELECT 1 FROM knowledge_pages WHERE id = :id FOR UPDATE"), {"id": page.id}
        )
        accepting = asyncio.create_task(store.accept(proposal.id, 1, page.title, BASE, None))
        async with asyncio.timeout(10):
            while not await watch.scalar(blocked):
                await asyncio.sleep(0.02)
        await deleting.execute(text("DELETE FROM knowledge_pages WHERE id = :id"), {"id": page.id})
    assert await accepting is None
    assert await store.proposals() == []


async def test_same_proposal_is_not_duplicated(stores):
    store, _ = stores
    first = await store.propose(NEW)
    again = await asyncio.gather(
        store.propose(NEW), store.propose(replace(NEW, reason="ещё раз", author="другой"))
    )
    assert [p.id for p in again] == [first.id, first.id]
    other = await store.propose(replace(NEW, sections=BASE | {"cause": "x"}))
    assert [p.id for p in await store.proposals()] == [first.id, other.id]


async def test_same_change_after_page_moved_on_is_new(stores):
    store, _ = stores
    page = await accepted(store)
    first = await store.propose(change(page, {"cause": "x"}))
    moved = await store.save(page.id, 1, "Новое название", BASE)
    second = await store.propose(change(moved, {"cause": "x"}))
    assert first.id != second.id


async def test_queue_limit(stores):
    store, _ = stores
    last: Any = None
    for number in range(MAX_PENDING):
        last = await store.propose(replace(NEW, title=f"Решение {number}"))
    with pytest.raises(GatewayError) as caught:
        await store.propose(NEW)
    assert caught.value.code == "knowledge_queue_full"
    repeated = await store.propose(replace(NEW, title=f"Решение {MAX_PENDING - 1}"))
    assert repeated.id == last.id


async def test_save_and_versions(stores):
    store, _ = stores
    page = await accepted(store)
    with pytest.raises(GatewayError) as caught:
        await store.save(page.id, 7, "x", BASE)
    assert caught.value.code == "knowledge_conflict"
    assert await store.save(uuid.uuid4(), 1, "x", BASE) is None
    # ничего не поменялось — версии не нужно
    assert await store.save(page.id, 1, page.title, dict(reversed(BASE.items()))) == page
    saved = await store.save(page.id, 1, page.title, BASE | {"cause": "x"}, "Возвращена версия 1")
    assert saved.revision == 2
    newest = (await store.versions(page.id))[0]
    assert (newest.author, newest.reason) == ("", "Возвращена версия 1")
    assert await store.versions(uuid.uuid4()) == []


async def test_pages_are_sorted_by_title(stores):
    store, _ = stores
    for title in ("яблоко", "Арбуз", "банан"):
        await accepted(store, title)
    assert [p.title for p in await store.pages()] == ["Арбуз", "банан", "яблоко"]


async def test_delete_removes_versions_and_proposals(stores):
    store, _ = stores
    page, other = await accepted(store), await accepted(store, "Другая")
    await store.propose(change(page, {"cause": "x"}))
    kept = await store.propose(change(other, {"cause": "x"}))
    assert await store.delete(page.id)
    assert (await store.versions(page.id), await store.proposals()) == ([], [kept])
    assert not await store.delete(page.id)
    assert await store.reject(kept.id)
    assert not await store.reject(kept.id)
    # дополнение к удалённой странице не принимается и не предлагается
    with pytest.raises(GatewayError) as caught:
        await store.propose(change(page, {"cause": "x"}))
    assert caught.value.code == "knowledge_not_found"


async def test_project_of_page(stores):
    store, projects = stores
    project = await projects.create(ProjectFields("Портал"))
    page = await accepted(store)
    moved = await store.set_project(page.id, project.id)
    assert moved == replace(page, project=project.id)
    assert await projects.delete(project.id)
    assert await store.page(page.id) == page
    assert await store.set_project(uuid.uuid4(), None) is None
    proposal = await store.propose(replace(NEW, title="Ещё"))
    with pytest.raises(GatewayError) as caught:
        await store.set_project(page.id, project.id)
    assert caught.value.code == "project_not_found"
    with pytest.raises(GatewayError) as caught:
        await store.accept(proposal.id, None, "Ещё", BASE, project.id)
    assert caught.value.code == "project_not_found"
    assert await store.proposals() == [proposal]
