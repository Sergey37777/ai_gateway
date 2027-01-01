"""Задачи и решения из встреч (этап 17)."""

import asyncio
import uuid
from dataclasses import replace
from datetime import date
from typing import Any

import pytest
from sqlalchemy import text

from ai_gateway.actions import FoundAction, NewAction, Scope, SqlActionStore
from ai_gateway.backends.base import DiarizationOptions
from ai_gateway.db.engine import make_sessions
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.projects import ProjectFields, SqlProjectStore
from ai_gateway.store import SqlTranscriptionStore
from tests.conftest import GatewayClient
from tests.fakes import (
    InMemoryActionStore,
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryProjectStore,
    InMemorySearchStore,
    InMemoryTranscriptionStore,
    make_result,
    new_transcription,
)

MOCKUPS = FoundAction("task", "Прислать макеты", "Анна", "до пятницы", 12.0)
LAUNCH = FoundAction("decision", "Запускаем без мобильной версии", "", "", None)


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def stores(request: pytest.FixtureRequest) -> Any:
    if request.param == "sql":
        sessions = make_sessions(request.getfixturevalue("pg_engine"))
        return SqlActionStore(sessions), SqlTranscriptionStore(sessions), SqlProjectStore(sessions)
    records, documents = InMemoryTranscriptionStore(), InMemoryDocumentStore()
    conversations = InMemoryConversationStore(documents=documents, transcriptions=records)
    projects = InMemoryProjectStore(InMemorySearchStore(records, documents, conversations))
    return InMemoryActionStore(records, projects), records, projects


async def meeting(records: Any, title: str = "Встреча") -> uuid.UUID:
    record = new_transcription(title)
    await records.create(record)
    await records.finish(record.id, make_result(), None, None)
    return record.id


def of(kind: str, sid: uuid.UUID) -> Scope:
    return Scope("project" if kind == "project" else "transcription", sid)


async def test_found_actions_wait_for_confirmation(stores):
    actions, records, _ = stores
    tid = await meeting(records)
    before = await actions.board(of("record", tid))
    assert (before.items, [(r.id, r.title, r.scanned_at) for r in before.records]) == (
        [],
        [(tid, "Встреча", None)],
    )

    assert await actions.save_scan(tid, [MOCKUPS, LAUNCH]) == 2
    board = await actions.board(of("record", tid))
    assert board.records[0].scanned_at is not None
    task, decision = board.items
    assert (task.kind, task.status, task.text, task.owner, task.due, task.start) == (
        "task",
        "proposed",
        "Прислать макеты",
        "Анна",
        "до пятницы",
        12.0,
    )
    assert (task.original, task.source, task.due_date) == ("Прислать макеты", "", None)
    assert (task.transcription, decision.status, decision.start) == (tid, "proposed", None)


async def test_new_scan_only_adds(stores):
    actions, records, _ = stores
    tid = await meeting(records)
    await actions.save_scan(tid, [MOCKUPS, LAUNCH, FoundAction("task", "Лишнее", "", "", 1.0)])
    task, decision, _ = (await actions.board(of("record", tid))).items
    assert await actions.set_status([task.id], "open") == 1
    assert await actions.set_status([decision.id, uuid.uuid4()], "rejected") == 1

    # непринятое остаётся, то же самое второй раз не появляется
    again = [MOCKUPS, LAUNCH, *[FoundAction("task", "Новое", "", "", 2.0)] * 2]
    assert await actions.save_scan(tid, again) == 1
    items = (await actions.board(of("record", tid))).items
    assert [(i.text, i.status) for i in items] == [
        ("Прислать макеты", "open"),
        ("Запускаем без мобильной версии", "rejected"),
        ("Лишнее", "proposed"),
        ("Новое", "proposed"),
    ]
    # ничего не нашлось — запись всё равно просмотрена
    assert await actions.save_scan(tid, []) == 0
    assert await actions.save_scan(uuid.uuid4(), [MOCKUPS]) is None


async def test_update_keeps_what_model_said(stores):
    actions, records, _ = stores
    tid = await meeting(records)
    await actions.save_scan(tid, [MOCKUPS])
    [item] = (await actions.board(of("record", tid))).items
    changed = await actions.update(
        item.id,
        {"text": "Прислать макеты главной", "due_date": date(2027, 1, 15), "status": "done"},
    )
    assert changed is not None
    assert (changed.text, changed.original) == ("Прислать макеты главной", "Прислать макеты")
    assert (changed.due_date, changed.status, changed.owner) == (date(2027, 1, 15), "done", "Анна")
    assert (await actions.board(of("record", tid))).items == [changed]
    # решение не бывает выполненным
    decision = await actions.update(item.id, {"kind": "decision"})
    assert decision is not None
    assert decision.status == "open"
    assert await actions.update(uuid.uuid4(), {"text": "Нет"}) is None


async def talk(records: Any, names: dict[str, str]) -> tuple[uuid.UUID, Speakers]:
    tid = await meeting(records)
    await records.request_diarization(tid, DiarizationOptions())
    await records.claim_diarization()
    turns = [LabeledTurn(n, n + 1, f"S{n}") for n in (1, 2, 3)]
    who = Speakers("m", turns, names)
    await records.finish_diarization(tid, who)
    return tid, who


async def owners(actions: Any, tid: uuid.UUID) -> list[str]:
    return [item.owner for item in (await actions.board(of("record", tid))).items]


async def test_renamed_speaker_is_renamed_in_actions(stores):
    actions, records, _ = stores
    tid, who = await talk(records, {"S1": "Анна", "S2": "Пётр"})
    other = await meeting(records)
    said = ("Анна", "Пётр", "Спикер 3", "Заказчик")
    for record in (tid, other):
        await actions.save_scan(
            record, [FoundAction("task", f"Дело {name}", name, "", 1.0) for name in said]
        )
    first, *_ = (await actions.board(of("record", tid))).items
    await actions.set_status([first.id], "open")

    # имена меняются местами: второе переименование не подхватывает первое
    names = {"S1": "Пётр", "S2": "Анна", "S3": "Мария"}
    assert await records.save_speakers(tid, replace(who, names=names))
    assert await owners(actions, tid) == ["Пётр", "Анна", "Мария", "Заказчик"]
    # имя сбросили — снова «Спикер N»
    assert await records.save_speakers(tid, replace(who, names=names | {"S3": ""}))
    assert await owners(actions, tid) == ["Пётр", "Анна", "Спикер 3", "Заказчик"]
    assert await owners(actions, other) == list(said)


@pytest.mark.postgres
async def test_rename_and_delete_do_not_block_each_other(pg_engine):
    """Оба меняют задачи записи: сначала каждый занимает саму запись."""
    sessions = make_sessions(pg_engine)
    records: Any = SqlTranscriptionStore(sessions)
    actions: Any = SqlActionStore(sessions)
    projects = SqlProjectStore(sessions)
    tid, who = await talk(records, {"S1": "Анна"})
    project = await projects.create(ProjectFields("Сайт"))
    await projects.move([("transcription", tid)], project.id)
    await actions.save_scan(tid, [MOCKUPS])
    [item] = (await actions.board(of("record", tid))).items
    await actions.set_status([item.id], "open")
    lock = text("SELECT 1 FROM transcriptions WHERE id = :id FOR UPDATE")
    waiting = text("SELECT count(*) FROM pg_locks WHERE NOT granted")
    named = replace(who, names={"S1": "Мария"})
    for change in (records.save_speakers(tid, named), records.delete(tid)):
        async with pg_engine.connect() as watch, pg_engine.begin() as other:
            await other.execute(lock, {"id": tid})
            task = asyncio.create_task(change)
            async with asyncio.timeout(5):
                while not await watch.scalar(waiting):
                    await asyncio.sleep(0.02)
            await other.execute(text("UPDATE action_items SET due = 'завтра'"))
        assert await task
    [left] = (await actions.board(of("project", project.id))).items
    assert (left.owner, left.due) == ("Мария", "завтра")


async def test_shared_speaker_name_stays_in_actions(stores):
    """Двух спикеров назвали одинаково: чьё дело — неизвестно, ответственный не меняется."""
    actions, records, _ = stores
    tid, who = await talk(records, {"S1": "Анна", "S2": "Анна"})
    await actions.save_scan(tid, [MOCKUPS])
    assert await records.save_speakers(tid, replace(who, names={"S1": "Анна", "S2": "Мария"}))
    assert await owners(actions, tid) == ["Анна"]


async def test_project_board_follows_records(stores):
    actions, records, projects = stores
    project = await projects.create(ProjectFields("Сайт"))
    first, second, other = [await meeting(records, name) for name in ("Первая", "Вторая", "Чужая")]
    waiting = new_transcription("Ещё распознаётся")
    await records.create(waiting)
    moved = [("transcription", tid) for tid in (first, second, waiting.id)]
    await projects.move(moved, project.id)
    for tid in (first, other):
        await actions.save_scan(tid, [MOCKUPS])
    manual = await actions.create(
        of("project", project.id), NewAction("task", "Позвонить", "Пётр", "", date(2027, 2, 1))
    )
    assert manual is not None
    assert (manual.status, manual.original, manual.transcription) == ("open", "", None)

    board = await actions.board(of("project", project.id))
    assert [(i.text, i.transcription) for i in board.items] == [
        ("Прислать макеты", first),
        ("Позвонить", None),
    ]
    assert {(r.title, r.scanned_at is None) for r in board.records} == {
        ("Первая", False),
        ("Вторая", True),
    }
    # запись ушла из проекта — вместе со своими задачами
    await projects.move([("transcription", first)], None)
    board = await actions.board(of("project", project.id))
    assert [i.text for i in board.items] == ["Позвонить"]
    assert (await actions.board(of("record", waiting.id))).records == []


async def test_deleted_record_leaves_confirmed_actions_to_project(stores):
    actions, records, projects = stores
    project = await projects.create(ProjectFields("Сайт"))
    inside, outside = await meeting(records, "Планёрка"), await meeting(records)
    await projects.move([("transcription", inside)], project.id)
    for tid in (inside, outside):
        found = [MOCKUPS, LAUNCH, FoundAction("task", "Лишнее", "", "", 1.0)]
        await actions.save_scan(tid, found)
        task, decision, _ = (await actions.board(of("record", tid))).items
        await actions.set_status([task.id, decision.id], "open")
        await actions.update(task.id, {"status": "done"})
        assert await records.delete(tid) is not None

    items = (await actions.board(of("project", project.id))).items
    assert [(i.text, i.status, i.source, i.start, i.transcription) for i in items] == [
        ("Прислать макеты", "done", "Планёрка", None, None),
        ("Запускаем без мобильной версии", "open", "Планёрка", None, None),
    ]
    # запись была без проекта: её задачам негде остаться
    assert not await actions.delete(task.id)


async def test_delete_and_unknown_scope(stores):
    actions, records, projects = stores
    project = await projects.create(ProjectFields("Сайт"))
    scope = of("project", project.id)
    item = await actions.create(scope, NewAction("task", "Позвонить"))
    assert item is not None
    assert await actions.delete(item.id)
    assert not await actions.delete(item.id)
    await actions.create(scope, NewAction("task", "Написать"))
    await projects.delete(project.id)
    for gone in (scope, of("record", uuid.uuid4())):
        assert await actions.board(gone) is None
        assert await actions.create(gone, NewAction("task", "Нет")) is None


# --- API -----------------------------------------------------------------------------------


async def record_in(client: GatewayClient) -> str:
    return str(await meeting(client.store))


async def test_actions_api(make_client):
    client = await make_client()
    tid = await record_in(client)
    found = {"kind": "task", "text": " Прислать макеты ", "owner": "Анна", "due": "", "start": 3.5}
    scan = await client.put(f"/api/actions/scans/{tid}", json={"items": [found]})
    assert (scan.status_code, scan.json()) == (200, {"added": 1})

    board = (await client.get("/api/actions", params={"transcription": tid})).json()
    [item] = board["data"]
    assert item | {"id": ""} == {
        "id": "",
        "kind": "task",
        "status": "proposed",
        "text": "Прислать макеты",
        "owner": "Анна",
        "due": "",
        "due_date": None,
        "start": 3.5,
        "original": "Прислать макеты",
        "source": "",
        "transcription": tid,
    }
    [record] = board["records"]
    assert (record["id"], record["title"], record["scanned_at"] is None) == (tid, "Встреча", False)

    accepted = await client.patch("/api/actions", json={"items": [item["id"]], "status": "open"})
    assert accepted.json() == {"updated": 1}
    url = f"/api/actions/{item['id']}"
    changed = await client.patch(url, json={"due_date": "2027-01-15", "owner": ""})
    assert changed.json() == item | {"status": "open", "due_date": "2027-01-15", "owner": ""}
    assert (await client.patch(url, json={"due_date": None})).json()["due_date"] is None
    assert (await client.delete(url)).status_code == 204
    for response in (await client.delete(url), await client.patch(url, json={"text": "a"})):
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "action_not_found"


async def test_manual_action_in_project(make_client):
    client = await make_client()
    project = (await client.post("/api/projects", json={"name": "Сайт"})).json()["id"]
    body = {"project": project, "kind": "decision", "text": "Пишем на React"}
    created = await client.post("/api/actions", json=body)
    assert created.status_code == 201
    assert (created.json()["status"], created.json()["transcription"]) == ("open", None)
    board = (await client.get("/api/actions", params={"project": project})).json()
    assert board == {"data": [created.json()], "records": []}


async def test_actions_errors(make_client):
    client = await make_client()
    tid, missing = await record_in(client), str(uuid.uuid4())
    get, post = client.get, client.post
    task = {"kind": "task", "text": "Позвонить"}
    for response, code in (
        (await get("/api/actions", params={"project": missing}), "project_not_found"),
        (await get("/api/actions", params={"transcription": "x"}), "transcription_not_found"),
        (await post("/api/actions", json=task | {"project": missing}), "project_not_found"),
        (
            await client.put(f"/api/actions/scans/{missing}", json={"items": []}),
            "transcription_not_found",
        ),
    ):
        assert (response.status_code, response.json()["error"]["code"]) == (404, code)
    for response in (
        await get("/api/actions"),
        await get("/api/actions", params={"project": missing, "transcription": tid}),
        await post("/api/actions", json=task),
        await post("/api/actions", json=task | {"transcription": tid, "text": " "}),
        await post("/api/actions", json=task | {"transcription": tid, "text": "а\x00б"}),
        await client.patch("/api/actions", json={"items": [missing], "status": "done"}),
        await client.put(f"/api/actions/scans/{tid}", json={"items": [task | {"start": -1}]}),
    ):
        assert response.status_code == 400, response.text
