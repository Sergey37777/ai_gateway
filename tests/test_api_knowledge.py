"""`/api/knowledge`: подтверждение предложений, правка и версии страниц (этап 18)."""

import uuid
from typing import Any

import pytest

from ai_gateway.errors import model_unavailable
from ai_gateway.knowledge import NewProposal, Sections
from tests.conftest import GatewayClient

URL = "/api/knowledge"
KEY = "sk-ant-api03-" + "a1B2" * 8
BASE: Sections = {"problem": "Docker не видит вход", "solution": "Задать DOCKER_CONFIG"}


async def propose(client: GatewayClient, title: str = "Docker из SSH", **extra: Any) -> str:
    sections: Any = BASE | extra
    new = NewProposal(None, None, title, sections, "Claude Opus 5.6", "")
    return str((await client.app.state.knowledge.propose(new)).id)


async def page_of(client: GatewayClient, title: str = "Docker из SSH", **extra: Any) -> Any:
    pid = await propose(client, title, **extra)
    body = {"revision": None, "title": title, "sections": BASE | extra}
    response = await client.post(f"{URL}/proposals/{pid}/accept", json=body)
    assert response.status_code == 200
    return response.json()


async def addition(client: GatewayClient, page: Any, **sections: str) -> str:
    changes: Any = sections
    new = NewProposal(uuid.UUID(page["id"]), page["revision"], None, changes, "Claude", "причина")
    return str((await client.app.state.knowledge.propose(new)).id)


def code(response: Any) -> tuple[int, str]:
    return response.status_code, response.json()["error"]["code"]


async def test_check_names_places_but_not_secrets(make_client):
    client = await make_client()
    body = {"title": "password=Qwerty123!", "sections": {"cause": "", "solution": KEY}}
    found = await client.post(f"{URL}/check", json=body)
    assert (found.status_code, found.json()) == (200, {"warnings": ["title", "solution"]})
    # черновик ещё не дописан: пустое и длинное — не ошибка
    draft = {"title": "", "sections": {"solution": "я" * 9000}}
    assert (await client.post(f"{URL}/check", json=draft)).json() == {"warnings": []}
    huge = {"title": "", "sections": {"solution": "я" * 100_001}}
    assert (await client.post(f"{URL}/check", json=huge)).status_code == 400


async def test_new_proposal_is_shown_and_accepted_as_corrected(make_client):
    client = await make_client()
    project = (await client.post("/api/projects", json={"name": "Портал"})).json()["id"]
    pid = await propose(client, symptoms="password=Qwerty123!")
    board = (await client.get(URL)).json()
    assert board["pages"] == []
    [item] = board["proposals"]
    assert (item["id"], item["page"], item["title"]) == (pid, None, "Docker из SSH")
    assert item["author"] == "Claude Opus 5.6"

    shown = (await client.get(f"{URL}/proposals/{pid}")).json()
    assert (shown["page"], shown["base_revision"], shown["similar"]) == (None, None, [])
    assert shown["warnings"] == ["symptoms"]
    assert shown["sections"] == BASE | {"symptoms": "password=Qwerty123!"}
    assert shown["text"].startswith("# Docker из SSH\n\n## Проблема\n\nDocker не видит вход")

    body = {"revision": None, "title": " Docker и SSH ", "sections": BASE, "project": project}
    accepted = await client.post(f"{URL}/proposals/{pid}/accept", json=body)
    page = accepted.json()
    assert (page["title"], page["sections"], page["revision"]) == ("Docker и SSH", BASE, 1)
    assert (page["project"], page["searchable"]) == (project, False)
    assert [(v["revision"], v["author"]) for v in page["versions"]] == [(1, "Claude Opus 5.6")]
    while await client.app.state.indexer.step():
        pass
    assert (await client.get(f"{URL}/pages/{page['id']}")).json() == page | {"searchable": True}
    board = (await client.get(URL)).json()
    assert (board["proposals"], [p["id"] for p in board["pages"]]) == ([], [page["id"]])
    # второе нажатие
    again = await client.post(f"{URL}/proposals/{pid}/accept", json=body)
    assert code(again) == (404, "knowledge_not_found")


async def test_addition_is_applied_to_the_current_page(make_client):
    client = await make_client()
    page = await page_of(client)
    pid = await addition(client, page, cause="wincred", problem="Новая проблема")
    edit = {"revision": 1, "title": "Другое название", "sections": BASE | {"applies_to": "29.1"}}
    assert (await client.put(f"{URL}/pages/{page['id']}", json=edit)).json()["revision"] == 2

    [item] = (await client.get(URL)).json()["proposals"]
    assert (item["page"], item["title"]) == (page["id"], "Другое название")
    shown = (await client.get(f"{URL}/proposals/{pid}")).json()
    assert (shown["base_revision"], shown["page"]["revision"]) == (1, 2)
    assert (shown["title"], shown["reason"], shown["similar"]) == ("Другое название", "причина", [])
    assert shown["sections"] == {
        "problem": "Новая проблема",
        "cause": "wincred",
        "solution": BASE["solution"],
        "applies_to": "29.1",
    }
    accept = f"{URL}/proposals/{pid}/accept"
    body = {"title": shown["title"], "sections": shown["sections"]}
    for revision in (1, None):
        stale = await client.post(accept, json=body | {"revision": revision})
        assert code(stale) == (409, "knowledge_conflict")
    wrong = await client.post(accept, json=body | {"revision": 2, "project": str(uuid.uuid4())})
    assert wrong.status_code == 400
    done = (await client.post(accept, json=body | {"revision": 2})).json()
    assert [(v["revision"], v["author"], v["reason"]) for v in done["versions"]] == [
        (3, "Claude", "причина"),
        (2, "", ""),
        (1, "Claude Opus 5.6", ""),
    ]


async def test_addition_that_no_longer_fits_is_shown_but_not_accepted(make_client):
    client = await make_client()
    page = await page_of(client)
    pid = await addition(client, page, failed_attempts="я" * 3000)
    long = BASE | {"symptoms": "я" * 3000, "cause": "я" * 2000, "solution": "я" * 7000}
    edit = {"revision": 1, "title": "Docker", "sections": long}
    assert (await client.put(f"{URL}/pages/{page['id']}", json=edit)).status_code == 200
    shown = await client.get(f"{URL}/proposals/{pid}")
    assert shown.status_code == 200
    body = {"revision": 2, "title": "Docker", "sections": shown.json()["sections"]}
    assert (await client.post(f"{URL}/proposals/{pid}/accept", json=body)).status_code == 400


async def test_page_is_edited_restored_moved_and_deleted(make_client):
    client = await make_client()
    page = await page_of(client)
    url = f"{URL}/pages/{page['id']}"
    edit = {"revision": 1, "title": "Docker", "sections": {"solution": "2", "problem": "1"}}
    assert (await client.put(url, json=edit)).json()["text"] == (
        "# Docker\n\n## Проблема\n\n1\n\n## Решение\n\n2\n"
    )
    assert code(await client.put(url, json=edit)) == (409, "knowledge_conflict")
    old = (await client.get(f"{url}/versions/1")).json()
    assert (old["title"], old["sections"], old["revision"]) == ("Docker из SSH", BASE, 1)
    assert code(await client.get(f"{url}/versions/9")) == (404, "knowledge_not_found")

    restored = (await client.post(f"{url}/restore", json={"revision": 2, "version": 1})).json()
    assert (restored["revision"], restored["title"], restored["sections"]) == (
        3,
        "Docker из SSH",
        BASE,
    )
    assert restored["versions"][0]["reason"] == "Возвращена версия 1"
    lost = await client.post(f"{url}/restore", json={"revision": 3, "version": 9})
    assert code(lost) == (404, "knowledge_not_found")

    project = (await client.post("/api/projects", json={"name": "Портал"})).json()["id"]
    moved = (await client.put(f"{url}/project", json={"project": project})).json()
    assert (moved["project"], moved["revision"]) == (project, 3)
    unknown = await client.put(f"{url}/project", json={"project": str(uuid.uuid4())})
    assert code(unknown) == (404, "project_not_found")

    pid = await addition(client, restored, cause="x")
    assert (await client.delete(url)).status_code == 204
    accept = {"revision": 3, "title": "Docker", "sections": BASE}
    for response in (
        await client.get(url),
        await client.delete(url),
        await client.put(url, json=accept),
        await client.put(f"{url}/project", json={"project": None}),
        await client.get(f"{URL}/proposals/{pid}"),
        await client.post(f"{URL}/proposals/{pid}/accept", json=accept),
    ):
        assert code(response) == (404, "knowledge_not_found")


async def test_reject(make_client):
    client = await make_client()
    pid = await propose(client)
    assert (await client.delete(f"{URL}/proposals/{pid}")).status_code == 204
    assert code(await client.delete(f"{URL}/proposals/{pid}")) == (404, "knowledge_not_found")


async def test_similar_pages(make_client):
    client = await make_client()
    for number in range(4):
        await page_of(client, f"Docker {number}")
    while await client.app.state.indexer.step():
        pass
    pid = await propose(client, "Docker ещё раз")
    shown = (await client.get(f"{URL}/proposals/{pid}")).json()
    assert len(shown["similar"]) == 3
    assert set(shown["similar"][0]) == {"id", "title"}

    async def broken(*_args: object) -> None:
        raise model_unavailable("нет")

    client.app.state.search.search = broken
    shown = await client.get(f"{URL}/proposals/{pid}")
    assert (shown.status_code, shown.json()["similar"]) == (200, [])


@pytest.mark.parametrize(
    "change",
    [
        {"title": ""},
        {"sections": {"problem": "x"}},
        {"sections": BASE | {"solution": "я" * 8001}},
        {"sections": BASE | {"cause": "a\x00"}},
        {"sections": BASE | {"other": "x"}},
        {"extra": 1},
    ],
)
async def test_bad_text_is_rejected(make_client, change):
    client = await make_client()
    page = await page_of(client)
    body = {"revision": 1, "title": "Docker", "sections": BASE} | change
    assert (await client.put(f"{URL}/pages/{page['id']}", json=body)).status_code == 400


async def test_ids_and_key(make_client):
    client = await make_client()
    for path in ("pages/1", "proposals/1", f"pages/{uuid.uuid4()}", f"proposals/{uuid.uuid4()}"):
        assert code(await client.get(f"{URL}/{path}")) == (404, "knowledge_not_found")
    closed = await make_client(api_key="secret")
    assert (await closed.get(URL)).status_code == 401
