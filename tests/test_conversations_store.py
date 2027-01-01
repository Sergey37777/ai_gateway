"""Хранилище диалогов: общее поведение фейка и SQL-реализации, плюс SQL-специфика.

SQL-варианты помечены `postgres` и по умолчанию не запускаются (`uv run pytest -m postgres`).
"""

import asyncio
import uuid
from dataclasses import replace
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from ai_gateway.conversations import (
    AssistantMessage,
    ChatSettings,
    ConversationStore,
    DocumentLink,
    ImagePart,
    ImportOrigin,
    ListQuery,
    SearchLink,
    SqlConversationStore,
    TranscriptionLink,
    Usage,
    UserMessage,
    Variants,
)
from ai_gateway.db.engine import make_sessions
from ai_gateway.documents import DocumentStore, SqlDocumentStore
from ai_gateway.errors import GatewayError
from ai_gateway.store import SqlTranscriptionStore, TranscriptionStore
from tests.fakes import (
    InMemoryConversationStore,
    InMemoryDocumentStore,
    InMemoryTranscriptionStore,
)
from tests.test_store_diarization import transcribed

SETTINGS = ChatSettings(
    model="qwen3-0.6b",
    system_prompt="Отвечай кратко",
    temperature=0.7,
    max_tokens=None,
    reasoning_effort="low",
)
IMAGE = ImagePart(name="cat.png", data_url="data:image/png;base64,iVBORw0KGgo=")


def question(text: str = "Что на картинке?", *, images: bool = False) -> UserMessage:
    return UserMessage(text=text, images=(IMAGE,) if images else ())


def answer(text: str = "Кот.", *, status: str = "done") -> AssistantMessage:
    return AssistantMessage(
        text=text,
        reasoning="думаю",
        status="error" if status == "error" else "stopped" if status == "stopped" else "done",
        error="сломалось" if status == "error" else None,
        usage=Usage(prompt_tokens=10, completion_tokens=3),
        model="qwen3-0.6b",
    )


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def store(request: pytest.FixtureRequest) -> ConversationStore:
    # синхронная фикстура: async pg_engine запрашивается вне работающего цикла
    if request.param == "memory":
        return InMemoryConversationStore()
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    return SqlConversationStore(make_sessions(engine))


@pytest.fixture
def sql_store(pg_engine: AsyncEngine) -> SqlConversationStore:
    return SqlConversationStore(make_sessions(pg_engine))


async def test_create_and_get(store):
    created = await store.create("Кот", SETTINGS, [question(images=True), answer()])
    assert created.meta.revision == 0
    assert created.meta.message_count == 2
    assert created.meta.settings == SETTINGS
    loaded = await store.get(created.meta.id)
    assert loaded is not None
    assert loaded.messages == (question(images=True), answer())
    assert loaded.meta == created.meta
    assert await store.get(uuid.uuid4()) is None


async def test_web_sources(store):
    web = {"queries": ["кот"], "sources": [{"url": "https://cats.example/"}]}
    settings = replace(SETTINGS, web_search=True)
    messages = [question(), replace(answer(), web=web)]
    created = await store.create("Кот", settings, messages)
    loaded = await store.get(created.meta.id)
    assert loaded is not None
    assert loaded.messages == tuple(messages)
    assert loaded.meta.settings.web_search is True


async def test_variants_kept_and_not_searched(store):
    hidden = (question("Про жирафа", images=True), replace(answer("Б"), variants=None))
    nested = (answer("А"), replace(question("Ещё"), variants=Variants(0, ((question("Было"),),))))
    messages = [
        replace(question("Про кота"), variants=Variants(1, (hidden,))),
        replace(answer(), variants=Variants(0, (nested,))),
    ]
    created = await store.create("Звери", SETTINGS, messages)
    loaded = await store.get(created.meta.id)
    assert loaded is not None
    assert loaded.messages == tuple(messages)
    assert loaded.meta.message_count == 2
    # ищется то, что показано
    assert (await store.list(ListQuery(q="жирафа"))).items == []
    assert len((await store.list(ListQuery(q="кота"))).items) == 1


async def test_replace_tail_append_truncate_replace(store):
    created = await store.create("Кот", SETTINGS, [question()])
    cid = created.meta.id
    appended = await store.replace_tail(cid, revision=0, start=1, messages=[answer()])
    assert appended.revision == 1
    assert appended.message_count == 2
    assert appended.updated_at > created.meta.updated_at
    await store.replace_tail(cid, revision=1, start=2, messages=[question("Ещё"), answer("Пёс")])
    replaced = await store.replace_tail(cid, revision=2, start=1, messages=[answer("Новый")])
    assert replaced.revision == 3
    loaded = await store.get(cid)
    assert loaded is not None
    assert loaded.messages == (question(), answer("Новый"))


async def test_replace_tail_conflict(store):
    created = await store.create("Кот", SETTINGS, [question()])
    with pytest.raises(GatewayError) as caught:
        await store.replace_tail(created.meta.id, revision=5, start=1, messages=[answer()])
    assert caught.value.status_code == 409
    assert caught.value.code == "conversation_conflict"
    loaded = await store.get(created.meta.id)
    assert loaded is not None
    assert loaded.meta.revision == 0
    assert loaded.messages == (question(),)


async def test_replace_tail_from_out_of_range(store):
    created = await store.create("Кот", SETTINGS, [question()])
    with pytest.raises(GatewayError) as caught:
        await store.replace_tail(created.meta.id, revision=0, start=2, messages=[answer()])
    assert caught.value.status_code == 400
    assert caught.value.param == "from"


async def test_replace_tail_not_found(store):
    with pytest.raises(GatewayError) as caught:
        await store.replace_tail(uuid.uuid4(), revision=0, start=0, messages=[])
    assert caught.value.status_code == 404
    assert caught.value.code == "conversation_not_found"


async def test_update_meta_keeps_revision_and_order(store):
    created = await store.create("Кот", SETTINGS, [question()])
    other = ChatSettings(
        model="qwen2.5vl-3b",
        system_prompt="",
        temperature=None,
        max_tokens=256,
        reasoning_effort=None,
    )
    meta = await store.update_meta(created.meta.id, title="Котики", settings=other)
    assert meta is not None
    assert (meta.title, meta.settings) == ("Котики", other)
    assert meta.revision == 0
    assert meta.updated_at == created.meta.updated_at
    assert await store.update_meta(uuid.uuid4(), title="x") is None


async def test_list_order_cursor(store):
    first = await store.create("Первый", SETTINGS, [question()])
    second = await store.create("Второй", SETTINGS, [question()])
    # запись в первый поднимает его наверх
    await store.replace_tail(first.meta.id, revision=0, start=1, messages=[answer()])
    page = await store.list(ListQuery(limit=1))
    assert [i.meta.id for i in page.items] == [first.meta.id]
    assert page.items[0].meta.message_count == 2
    assert page.next is not None
    rest = await store.list(ListQuery(limit=1, before=page.next))
    assert [i.meta.id for i in rest.items] == [second.meta.id]
    assert rest.next is None


async def test_search_title_and_messages(store):
    by_title = await store.create("Котики", SETTINGS, [question("Привет")])
    by_message = await store.create("Разное", SETTINGS, [question("Расскажи про котиков")])
    await store.create("Собаки", SETTINGS, [question("Гав")])
    page = await store.list(ListQuery(q="котик"))
    found = {i.meta.id: i.snippet for i in page.items}
    assert set(found) == {by_title.meta.id, by_message.meta.id}
    assert found[by_title.meta.id] is None
    assert found[by_message.meta.id] is not None


async def test_delete(store):
    created = await store.create("Кот", SETTINGS, [question()])
    assert await store.delete(created.meta.id) is True
    assert await store.get(created.meta.id) is None
    assert await store.delete(created.meta.id) is False


@pytest.mark.postgres
async def test_search_stemming_and_snippet(sql_store):
    created = await sql_store.create(
        "Животные", SETTINGS, [question("Привет"), answer("У меня живёт кошка по имени Муся")]
    )
    page = await sql_store.list(ListQuery(q="кошками"))
    assert [i.meta.id for i in page.items] == [created.meta.id]
    assert page.items[0].snippet is not None
    assert "«кошка»" in page.items[0].snippet


@pytest.mark.postgres
@pytest.mark.parametrize("q", ['"кот" -пёс', '"', "-", "кот OR"])
async def test_search_special_characters(sql_store, q):
    await sql_store.create("Кот", SETTINGS, [question("кот")])
    await sql_store.list(ListQuery(q=q))


@pytest.mark.postgres
async def test_concurrent_replace_tail_one_wins(sql_store):
    created = await sql_store.create("Кот", SETTINGS, [question()])
    results = await asyncio.gather(
        sql_store.replace_tail(created.meta.id, revision=0, start=1, messages=[answer("А")]),
        sql_store.replace_tail(created.meta.id, revision=0, start=1, messages=[answer("Б")]),
        return_exceptions=True,
    )
    errors = [r for r in results if isinstance(r, GatewayError)]
    assert len(errors) == 1
    assert errors[0].code == "conversation_conflict"
    loaded = await sql_store.get(created.meta.id)
    assert loaded is not None
    assert loaded.meta.revision == 1
    assert len(loaded.messages) == 2


@pytest.mark.postgres
async def test_replace_tail_atomic(sql_store):
    created = await sql_store.create("Кот", SETTINGS, [question(), answer()])
    # NUL в тексте PostgreSQL не принимает: вторая вставка падает после удаления хвоста
    broken = answer("плохой\x00ответ")
    with pytest.raises(Exception):  # noqa: B017 — тип ошибки драйвера не важен, важен откат
        await sql_store.replace_tail(
            created.meta.id, revision=0, start=1, messages=[answer("ок"), broken]
        )
    loaded = await sql_store.get(created.meta.id)
    assert loaded is not None
    assert loaded.meta.revision == 0
    assert loaded.messages == (question(), answer())


# --- вопросы к документам (этап 6) -----------------------------------------------------


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def linked(request: pytest.FixtureRequest) -> tuple[ConversationStore, DocumentStore]:
    if request.param == "memory":
        documents = InMemoryDocumentStore()
        conversations = InMemoryConversationStore(documents=documents)
        documents.conversations = conversations
        return conversations, documents
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    sessions = make_sessions(engine)
    return SqlConversationStore(sessions), SqlDocumentStore(sessions)


async def test_create_with_document(linked):
    conversations, documents = linked
    doc = await documents.create("Спека", "spec.md", "markdown", "# Спека")
    link = DocumentLink(id=doc.meta.id, quote="FOR UPDATE", context="# Спека")
    created = await conversations.create("FOR UPDATE", SETTINGS, [question()], document=link)
    meta = created.meta
    assert (meta.document_id, meta.quote, meta.context) == (doc.meta.id, "FOR UPDATE", "# Спека")
    loaded = await conversations.get(meta.id)
    assert loaded is not None
    assert loaded.meta == meta
    got = await documents.get(doc.meta.id)
    assert got is not None
    assert got.meta.question_count == 1


async def test_create_with_missing_document(linked):
    conversations, _ = linked
    link = DocumentLink(id=uuid.uuid4(), quote="ц", context="к")
    with pytest.raises(GatewayError) as caught:
        await conversations.create("q", SETTINGS, [question()], document=link)
    assert (caught.value.status_code, caught.value.code) == (404, "document_not_found")


async def test_list_filters_by_document(linked):
    conversations, documents = linked
    doc = await documents.create("Спека", "spec.md", "markdown", "текст")
    chat = await conversations.create("Чат", SETTINGS, [question()])
    asked = await conversations.create(
        "Вопрос", SETTINGS, [question()], document=DocumentLink(doc.meta.id, "ц", "к")
    )
    plain = await conversations.list(ListQuery())
    assert [i.meta.id for i in plain.items] == [chat.meta.id]
    by_doc = await conversations.list(ListQuery(document=doc.meta.id))
    assert [i.meta.id for i in by_doc.items] == [asked.meta.id]
    assert by_doc.items[0].meta.quote == "ц"


async def test_delete_document_cascades_questions(linked):
    conversations, documents = linked
    doc = await documents.create("Спека", "spec.md", "markdown", "текст")
    asked = await conversations.create(
        "Вопрос", SETTINGS, [question(), answer()], document=DocumentLink(doc.meta.id, "ц", "к")
    )
    assert await documents.delete(doc.meta.id) is True
    assert await conversations.get(asked.meta.id) is None


# --- вопросы к записям (этап 9) --------------------------------------------------------


@pytest.fixture(params=["memory", pytest.param("sql", marks=pytest.mark.postgres)])
def recorded(request: pytest.FixtureRequest) -> tuple[ConversationStore, TranscriptionStore]:
    if request.param == "memory":
        records = InMemoryTranscriptionStore()
        conversations = InMemoryConversationStore(transcriptions=records)
        records.conversations = conversations
        return conversations, records
    engine: AsyncEngine = request.getfixturevalue("pg_engine")
    sessions = make_sessions(engine)
    return SqlConversationStore(sessions), SqlTranscriptionStore(sessions)


async def test_record_questions(recorded):
    conversations, records = recorded
    tid = await transcribed(records, None)
    chat = await conversations.create("Чат", SETTINGS, [question()])
    link = TranscriptionLink(tid, "[00:00] Привет")
    asked = await conversations.create("Конспект", SETTINGS, [question()], transcription=link)
    meta = asked.meta
    assert (meta.transcription_id, meta.context) == (tid, "[00:00] Привет")
    assert (meta.document_id, meta.quote) == (None, None)
    loaded = await conversations.get(meta.id)
    assert loaded is not None and loaded.meta == meta
    plain = await conversations.list(ListQuery())
    assert [i.meta.id for i in plain.items] == [chat.meta.id]
    mine = await conversations.list(ListQuery(transcription=tid))
    assert [i.meta.id for i in mine.items] == [meta.id]
    # запись удалили — её вопросы не нужны, обычный диалог остаётся
    assert await records.delete(tid) is not None
    assert await conversations.get(meta.id) is None
    assert await conversations.get(chat.meta.id) is not None


async def test_record_question_missing_record(recorded):
    conversations, _ = recorded
    with pytest.raises(GatewayError) as caught:
        await conversations.create(
            "q", SETTINGS, [question()], transcription=TranscriptionLink(uuid.uuid4(), "к")
        )
    assert (caught.value.status_code, caught.value.code) == (404, "transcription_not_found")


# --- ответы по архиву (этап 11) --------------------------------------------------------


async def test_archive_answers(recorded):
    conversations, records = recorded
    tid = await transcribed(records, None)
    chat = await conversations.create("Чат", SETTINGS, [question()])
    sources: tuple[dict[str, object], ...] = tuple(
        {"kind": kind, "id": str(sid), "text": "в марте"}
        for kind, sid in (("transcription", tid), ("conversation", chat.meta.id))
    )
    link = SearchLink("[1] в марте", sources)
    asked = await conversations.create("Когда", SETTINGS, [question()], search=link)
    assert (asked.meta.sources, asked.meta.context) == (sources, "[1] в марте")
    assert asked.deleted == frozenset()
    assert await conversations.get(asked.meta.id) == asked

    assert [i.meta.id for i in (await conversations.list(ListQuery())).items] == [chat.meta.id]
    mine = await conversations.list(ListQuery(search=True))
    assert [i.meta.id for i in mine.items] == [asked.meta.id]

    assert await records.delete(tid) is not None
    kept = await conversations.get(asked.meta.id)
    assert kept is not None
    assert (kept.meta.sources, kept.deleted) == (sources, frozenset({tid}))


# --- импорт (этап 6.3) -----------------------------------------------------------------

CREATED = datetime(2024, 3, 1, 10, tzinfo=UTC)
UPDATED = datetime(2024, 3, 2, 9, 30, tzinfo=UTC)


def origin(source: str = "chatgpt", cid: str = "conv-1") -> ImportOrigin:
    return ImportOrigin(source=source, id=cid, created_at=CREATED, updated_at=UPDATED)


async def test_create_imported_dates_and_unique(store):
    created = await store.create("Старый", SETTINGS, [question(), answer()], imported=origin())
    assert (created.meta.created_at, created.meta.updated_at) == (CREATED, UPDATED)
    got = await store.get(created.meta.id)
    assert got is not None
    assert (got.meta.created_at, got.meta.updated_at) == (CREATED, UPDATED)
    with pytest.raises(GatewayError) as error:
        await store.create("Повтор", SETTINGS, [question()], imported=origin())
    assert error.value.status_code == 409
    assert error.value.code == "conversation_exists"
    await store.create("Claude", SETTINGS, [question()], imported=origin("claude"))
    # импортированный диалог встаёт в список по своей дате — после свежих
    fresh = await store.create("Новый", SETTINGS, [question()])
    page = await store.list(ListQuery())
    assert page.items[0].meta.id == fresh.meta.id


@pytest.mark.postgres
async def test_long_message_saved_and_found(sql_store):
    # tsvector не больше 1 МБ: длинное сообщение (вложение из экспорта) не должно ронять запись
    # уникальные слова: повтор одного слова tsvector не раздувает
    text = "Распознавание речи. " + " ".join(f"w{i:x}q" for i in range(300_000))
    created = await sql_store.create("Длинный", SETTINGS, [question(text)])
    page = await sql_store.list(ListQuery(q="распознавание"))
    assert [i.meta.id for i in page.items] == [created.meta.id]
