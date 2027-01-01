"""Миграции Alembic на настоящем PostgreSQL (`pytest -m postgres`)."""

import asyncio
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from ai_gateway.db.engine import downgrade, migrate

pytestmark = pytest.mark.postgres


async def _tables(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
        )
        return {row[0] for row in rows}


async def test_upgrade_creates_tables(pg_engine):
    assert {"transcriptions", "transcription_results", "alembic_version"} <= await _tables(
        pg_engine
    )


async def test_search_column_uses_russian_stemming(pg_engine):
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO transcriptions (id, status, source, title, filename, model, options, "
                "text) VALUES (:id, 'done', 'ui', 'Совещание', 'a.wav', 'm', '{}', "
                "'Распознавание речи')"
            ),
            {"id": uuid.uuid4()},
        )
        found = await connection.execute(
            text(
                "SELECT count(*) FROM transcriptions "
                "WHERE search @@ websearch_to_tsquery('russian', 'распознавания')"
            )
        )
        assert found.scalar_one() == 1


async def test_downgrade_base_and_back(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "base")
    assert "transcriptions" not in await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert "transcriptions" in await _tables(pg_engine)


CONVERSATION_TABLES = {"conversations", "conversation_messages"}


async def _insert_conversation(connection: AsyncConnection, title: str = "Диалог") -> uuid.UUID:
    cid = uuid.uuid4()
    await connection.execute(
        text("INSERT INTO conversations (id, title, settings) VALUES (:id, :title, '{}')"),
        {"id": cid, "title": title},
    )
    return cid


async def test_upgrade_creates_conversation_tables(pg_engine):
    assert CONVERSATION_TABLES <= await _tables(pg_engine)


async def test_message_role_check(pg_engine):
    async with pg_engine.begin() as connection:
        cid = await _insert_conversation(connection)
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(
                text(
                    "INSERT INTO conversation_messages (conversation_id, position, role, text, "
                    "status) VALUES (:id, 0, 'user', 'вопрос', 'done')"
                ),
                {"id": cid},
            )
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(
                text(
                    "INSERT INTO conversation_messages (conversation_id, position, role, text) "
                    "VALUES (:id, 0, 'assistant', 'ответ без статуса')"
                ),
                {"id": cid},
            )


async def test_conversation_search_stemming(pg_engine):
    async with pg_engine.begin() as connection:
        await _insert_conversation(connection, "Котики и кошки")
        found = await connection.execute(
            text(
                "SELECT count(*) FROM conversations "
                "WHERE search @@ websearch_to_tsquery('russian', 'котик')"
            )
        )
        assert found.scalar_one() == 1


async def test_cascade_delete_messages(pg_engine):
    async with pg_engine.begin() as connection:
        cid = await _insert_conversation(connection)
        await connection.execute(
            text(
                "INSERT INTO conversation_messages (conversation_id, position, role, text) "
                "VALUES (:id, 0, 'user', 'вопрос')"
            ),
            {"id": cid},
        )
        await connection.execute(text("DELETE FROM conversations WHERE id = :id"), {"id": cid})
        left = await connection.execute(text("SELECT count(*) FROM conversation_messages"))
        assert left.scalar_one() == 0


async def test_downgrade_0001_drops_only_conversations(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0001")
    tables = await _tables(pg_engine)
    assert not CONVERSATION_TABLES & tables
    assert {"transcriptions", "transcription_results"} <= tables
    await asyncio.to_thread(migrate, postgres_url)
    assert CONVERSATION_TABLES <= await _tables(pg_engine)


async def _columns(engine: AsyncEngine, table: str) -> set[str]:
    async with engine.connect() as connection:
        rows = await connection.execute(
            text("SELECT column_name FROM information_schema.columns WHERE table_name = :t"),
            {"t": table},
        )
        return {row[0] for row in rows}


async def _insert_document(connection: AsyncConnection, title: str = "Документ") -> uuid.UUID:
    did = uuid.uuid4()
    await connection.execute(
        text(
            "INSERT INTO documents (id, title, filename, format, text, chars) "
            "VALUES (:id, :title, 'a.md', 'markdown', 'Распознавание речи', 18)"
        ),
        {"id": did, "title": title},
    )
    return did


async def test_upgrade_creates_documents(pg_engine):
    assert "documents" in await _tables(pg_engine)
    assert {"document_id", "quote", "context"} <= await _columns(pg_engine, "conversations")


async def test_document_format_check(pg_engine):
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(
                text(
                    "INSERT INTO documents (id, title, filename, format, text, chars) "
                    "VALUES (:id, 't', 'a.html', 'html', '', 0)"
                ),
                {"id": uuid.uuid4()},
            )


async def test_document_search_title_and_text(pg_engine):
    async with pg_engine.begin() as connection:
        await _insert_document(connection, "Котики")
        found = await connection.execute(
            text(
                "SELECT count(*) FROM documents WHERE search @@ websearch_to_tsquery('russian', "
                "'котик') AND search @@ websearch_to_tsquery('russian', 'распознавания')"
            )
        )
        assert found.scalar_one() == 1


async def test_conversation_document_check_and_cascade(pg_engine):
    async with pg_engine.begin() as connection:
        did = await _insert_document(connection)
        await connection.execute(
            text(
                "INSERT INTO conversations (id, title, settings, document_id, quote, context) "
                "VALUES (:id, 'q', '{}', :did, 'цитата', 'контекст')"
            ),
            {"id": uuid.uuid4(), "did": did},
        )
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(
                text(
                    "INSERT INTO conversations (id, title, settings, document_id) "
                    "VALUES (:id, 'q', '{}', :did)"
                ),
                {"id": uuid.uuid4(), "did": did},
            )
    async with pg_engine.begin() as connection:
        await connection.execute(text("DELETE FROM documents WHERE id = :id"), {"id": did})
        left = await connection.execute(text("SELECT count(*) FROM conversations"))
        assert left.scalar_one() == 0


async def test_downgrade_0002_drops_documents(pg_engine, postgres_url):
    async with pg_engine.begin() as connection:
        did = await _insert_document(connection)
        await _insert_conversation(connection, "обычный")
        await connection.execute(
            text(
                "INSERT INTO conversations (id, title, settings, document_id, quote, context) "
                "VALUES (:id, 'вопрос', '{}', :did, 'ц', 'к')"
            ),
            {"id": uuid.uuid4(), "did": did},
        )
    await asyncio.to_thread(downgrade, postgres_url, "0002")
    assert "documents" not in await _tables(pg_engine)
    assert "document_id" not in await _columns(pg_engine, "conversations")
    async with pg_engine.connect() as connection:
        titles = await connection.execute(text("SELECT title FROM conversations"))
        assert [row[0] for row in titles] == ["обычный"]
    await asyncio.to_thread(migrate, postgres_url)
    assert "documents" in await _tables(pg_engine)


async def test_conversation_import_columns_and_unique(pg_engine):
    assert {"import_source", "import_id"} <= await _columns(pg_engine, "conversations")
    insert = text(
        "INSERT INTO conversations (id, title, settings, import_source, import_id) "
        "VALUES (:id, 'x', '{}'::jsonb, :source, :iid)"
    )
    async with pg_engine.begin() as connection:
        await connection.execute(insert, {"id": uuid.uuid4(), "source": "claude", "iid": "a"})
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(insert, {"id": uuid.uuid4(), "source": "claude", "iid": "a"})
    # источник без id (и наоборот) — нарушение CHECK
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(insert, {"id": uuid.uuid4(), "source": "claude", "iid": None})


async def test_downgrade_0003_drops_import_columns(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0003")
    assert not {"import_source", "import_id"} & await _columns(pg_engine, "conversations")
    assert "search" in await _columns(pg_engine, "conversation_messages")
    await asyncio.to_thread(migrate, postgres_url)
    assert {"import_source", "import_id"} <= await _columns(pg_engine, "conversations")


DIARIZATION_COLUMNS = {
    "diarization_status",
    "diarization_error",
    "diarization_options",
    "diarization_requested_at",
    "diarization_speakers",
}


async def test_diarization_columns_and_check(pg_engine):
    assert DIARIZATION_COLUMNS <= await _columns(pg_engine, "transcriptions")
    assert "speakers" in await _columns(pg_engine, "transcription_results")
    insert = text(
        "INSERT INTO transcriptions (id, status, source, title, filename, model, options, "
        "diarization_status) VALUES (:id, 'done', 'ui', 'x', 'a.wav', 'm', '{}', :status)"
    )
    async with pg_engine.begin() as connection:
        await connection.execute(insert, {"id": uuid.uuid4(), "status": "queued"})
        await connection.execute(insert, {"id": uuid.uuid4(), "status": None})
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(insert, {"id": uuid.uuid4(), "status": "cancelled"})


async def test_downgrade_0004_drops_diarization(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0004")
    assert not DIARIZATION_COLUMNS & await _columns(pg_engine, "transcriptions")
    assert "speakers" not in await _columns(pg_engine, "transcription_results")
    await asyncio.to_thread(migrate, postgres_url)
    assert DIARIZATION_COLUMNS <= await _columns(pg_engine, "transcriptions")


async def test_0006_adds_edit_columns_to_existing_results(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0005")
    assert not {"revision", "original"} & await _columns(pg_engine, "transcription_results")
    tid = uuid.uuid4()
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO transcriptions (id, status, source, title, filename, model, options) "
                "VALUES (:id, 'done', 'ui', 'x', 'a.wav', 'm', '{}')"
            ),
            {"id": tid},
        )
        await connection.execute(
            text(
                "INSERT INTO transcription_results (transcription_id, segments) VALUES (:id, '[]')"
            ),
            {"id": tid},
        )
    await asyncio.to_thread(migrate, postgres_url)
    async with pg_engine.connect() as connection:
        row = (
            await connection.execute(text("SELECT revision, original FROM transcription_results"))
        ).one()
    assert tuple(row) == (0, None)


async def test_0007_keeps_questions_and_downgrade_drops_record_ones(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0006")
    did, tid = uuid.uuid4(), uuid.uuid4()
    insert = (
        "INSERT INTO conversations (id, title, settings, document_id, quote, context) "
        "VALUES (:id, 'в', '{}', :doc, :quote, :context)"
    )
    plain, asked, record = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO documents (id, title, filename, format, text, chars) "
                "VALUES (:id, 'd', 'd.md', 'markdown', 't', 1)"
            ),
            {"id": did},
        )
        await connection.execute(
            text(
                "INSERT INTO transcriptions (id, status, source, title, filename, model, options) "
                "VALUES (:id, 'done', 'ui', 'x', 'a.wav', 'm', '{}')"
            ),
            {"id": tid},
        )
        none = {"doc": None, "quote": None, "context": None}
        await connection.execute(text(insert), {"id": plain, **none})
        await connection.execute(
            text(insert), {"id": asked, "doc": did, "quote": "ц", "context": "к"}
        )
    await asyncio.to_thread(migrate, postgres_url)
    link = text(
        "INSERT INTO conversations (id, title, settings, transcription_id, quote, context) "
        "VALUES (:id, 'в', '{}', :tid, :quote, :context)"
    )
    async with pg_engine.begin() as connection:
        await connection.execute(link, {"id": record, "tid": tid, "quote": None, "context": "к"})
    for quote, context in (("ц", "к"), (None, None)):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(
                    link, {"id": uuid.uuid4(), "tid": tid, "quote": quote, "context": context}
                )
    await asyncio.to_thread(downgrade, postgres_url, "0006")
    async with pg_engine.connect() as connection:
        left = set((await connection.execute(text("SELECT id FROM conversations"))).scalars())
    assert left == {plain, asked}
    await asyncio.to_thread(migrate, postgres_url)


async def test_0008_installed_models_and_downgrade(pg_engine, postgres_url):
    assert "installed_models" in await _tables(pg_engine)
    await asyncio.to_thread(downgrade, postgres_url, "0007")
    assert "installed_models" not in await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert "installed_models" in await _tables(pg_engine)


async def test_0009_cloud_models_and_downgrade(pg_engine, postgres_url):
    assert "cloud_models" in await _tables(pg_engine)
    await asyncio.to_thread(downgrade, postgres_url, "0008")
    assert "cloud_models" not in await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert "cloud_models" in await _tables(pg_engine)


SEARCH_TABLES = {"search_sources", "search_chunks"}


async def test_0010_search_tables_and_downgrade(pg_engine, postgres_url):
    assert SEARCH_TABLES <= await _tables(pg_engine)
    insert = text(
        "INSERT INTO conversations (id, title, settings, context, sources) "
        "VALUES (:id, :title, '{}', :context, cast(:sources AS jsonb))"
    )
    async with pg_engine.begin() as connection:
        await _insert_conversation(connection, "обычный")
        answer = {"id": uuid.uuid4(), "title": "ответ", "context": "к", "sources": "[]"}
        await connection.execute(insert, answer)
    # источники без контекста и вопрос к документу с источниками — нарушение CHECK
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(insert, answer | {"id": uuid.uuid4(), "context": None})
    await asyncio.to_thread(downgrade, postgres_url, "0009")
    assert not SEARCH_TABLES & await _tables(pg_engine)
    async with pg_engine.connect() as connection:
        titles = await connection.execute(text("SELECT title FROM conversations"))
        assert [row[0] for row in titles] == ["обычный"]
    await asyncio.to_thread(migrate, postgres_url)
    assert SEARCH_TABLES <= await _tables(pg_engine)


async def test_0011_gateways_and_downgrade(pg_engine, postgres_url):
    tables = {"gateways", "gateway_models"}
    assert tables <= await _tables(pg_engine)
    await asyncio.to_thread(downgrade, postgres_url, "0010")
    assert not tables & await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert tables <= await _tables(pg_engine)


async def test_search_source_belongs_to_exactly_one(pg_engine):
    insert = text(
        "INSERT INTO search_sources (document_id, conversation_id, fingerprint, indexed_at) "
        "VALUES (:did, :cid, 'f', now())"
    )
    async with pg_engine.begin() as connection:
        did, cid = await _insert_document(connection), await _insert_conversation(connection)
        await connection.execute(insert, {"did": did, "cid": None})
    for bad in ({"did": None, "cid": None}, {"did": did, "cid": cid}, {"did": did, "cid": None}):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(insert, bad)


async def test_0012_agent_access_and_downgrade(pg_engine, postgres_url):
    assert "agent_access" in await _tables(pg_engine)
    await asyncio.to_thread(downgrade, postgres_url, "0011")
    assert "agent_access" not in await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    insert = text("INSERT INTO agent_access (document_id, conversation_id) VALUES (:did, :cid)")
    async with pg_engine.begin() as connection:
        did, cid = await _insert_document(connection), await _insert_conversation(connection)
        await connection.execute(insert, {"did": did, "cid": None})
    for bad in ({"did": None, "cid": None}, {"did": did, "cid": cid}, {"did": did, "cid": None}):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(insert, bad)


async def test_0013_cloud_efforts_keep_models(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0012")
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO cloud_models (name, model, title, context_length, input_price, "
                "output_price, vision) VALUES ('c', 'a/c', 'C', 8192, 1, 1, false)"
            )
        )
    await asyncio.to_thread(migrate, postgres_url)
    async with pg_engine.connect() as connection:
        rows = await connection.execute(text("SELECT efforts, default_effort FROM cloud_models"))
        # NULL — «неизвестно»: пустой список значил бы, что выбирать нечего
        assert [tuple(row) for row in rows] == [(None, None)]


async def test_0014_projects_and_downgrade(pg_engine, postgres_url):
    tables = {"projects", "project_items"}
    await asyncio.to_thread(downgrade, postgres_url, "0013")
    assert not tables & await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert tables <= await _tables(pg_engine)
    insert = text(
        "INSERT INTO project_items (project_id, document_id, conversation_id) "
        "VALUES (:pid, :did, :cid)"
    )
    pid = uuid.uuid4()
    async with pg_engine.begin() as connection:
        await connection.execute(
            text("INSERT INTO projects (id, name) VALUES (:id, 'Сайт')"), {"id": pid}
        )
        did, cid = await _insert_document(connection), await _insert_conversation(connection)
        await connection.execute(insert, {"pid": pid, "did": did, "cid": None})
    for bad in ({"did": None, "cid": None}, {"did": did, "cid": cid}, {"did": did, "cid": None}):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(insert, bad | {"pid": pid})


async def test_0015_actions_and_downgrade(pg_engine, postgres_url):
    tables = {"action_items", "action_scans"}
    await asyncio.to_thread(downgrade, postgres_url, "0014")
    assert not tables & await _tables(pg_engine)
    await asyncio.to_thread(migrate, postgres_url)
    assert tables <= await _tables(pg_engine)
    insert = text(
        "INSERT INTO action_items (id, project_id, kind, status, text) "
        "VALUES (:id, :pid, :kind, :status, 'Позвонить')"
    )
    pid = uuid.uuid4()
    good = {"pid": pid, "kind": "task", "status": "open"}
    async with pg_engine.begin() as connection:
        await connection.execute(
            text("INSERT INTO projects (id, name) VALUES (:id, 'Сайт')"), {"id": pid}
        )
        await connection.execute(insert, good | {"id": uuid.uuid4()})
    for bad in ({"pid": None}, {"kind": "idea"}, {"status": "lost"}):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(insert, good | bad | {"id": uuid.uuid4()})


async def test_0016_knowledge_and_downgrade(pg_engine, postgres_url):
    tables = {"knowledge_pages", "knowledge_versions", "knowledge_proposals"}
    await asyncio.to_thread(downgrade, postgres_url, "0015")
    assert not tables & await _tables(pg_engine)
    source = text(
        "INSERT INTO search_sources (document_id, fingerprint, indexed_at) "
        "VALUES (:did, 'прежний', now()) RETURNING id"
    )
    async with pg_engine.begin() as connection:
        did = await _insert_document(connection)
        sid = (await connection.execute(source, {"did": did})).scalar_one()
        await connection.execute(
            text(
                "INSERT INTO search_chunks (source_id, position, text, caption, speakers) "
                "VALUES (:sid, 0, 'текст', 'подпись', '[]')"
            ),
            {"sid": sid},
        )
    await asyncio.to_thread(migrate, postgres_url)
    assert tables <= await _tables(pg_engine)
    pid = uuid.uuid4()
    link = text(
        "INSERT INTO search_sources (document_id, knowledge_id, fingerprint, indexed_at) "
        "VALUES (:did, :pid, 'f', now())"
    )
    left = text("SELECT fingerprint, document_id FROM search_sources ORDER BY id")
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(
                "INSERT INTO knowledge_pages (id, title, sections, revision) "
                "VALUES (:id, 'Docker', '{}', 1)"
            ),
            {"id": pid},
        )
        await connection.execute(link, {"did": None, "pid": pid})
    for bad in ({"did": did, "pid": pid}, {"did": None, "pid": pid}, {"did": None, "pid": None}):
        with pytest.raises(IntegrityError):
            async with pg_engine.begin() as connection:
                await connection.execute(link, bad)
    # индекс прежних материалов не пересчитывается, индекс страницы при откате уходит
    async with pg_engine.connect() as connection:
        assert len((await connection.execute(left)).all()) == 2
    await asyncio.to_thread(downgrade, postgres_url, "0015")
    async with pg_engine.connect() as connection:
        assert [tuple(r) for r in await connection.execute(left)] == [("прежний", did)]
        chunks = await connection.execute(text("SELECT count(*) FROM search_chunks"))
        assert chunks.scalar_one() == 1
    await asyncio.to_thread(migrate, postgres_url)


async def test_0017_web_search_keeps_messages(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0016")
    insert = (
        "INSERT INTO conversation_messages (conversation_id, position, role, text, status{}) "
        "VALUES (:cid, {}, {}{})"
    )
    async with pg_engine.begin() as connection:
        cid = await _insert_conversation(connection)
        await connection.execute(
            text(insert.format("", 0, "'assistant', 'Кот', 'done'", "")), {"cid": cid}
        )
    await asyncio.to_thread(migrate, postgres_url)
    assert "web_access" in await _tables(pg_engine)
    async with pg_engine.begin() as connection:
        await connection.execute(
            text(insert.format(", web", 1, "'assistant', 'Пёс', 'done'", ", '{}'")), {"cid": cid}
        )
    with pytest.raises(IntegrityError):
        async with pg_engine.begin() as connection:
            await connection.execute(
                text(insert.format(", web", 2, "'user', 'Кто?', NULL", ", '{}'")), {"cid": cid}
            )
    await asyncio.to_thread(downgrade, postgres_url, "0016")
    assert "web_access" not in await _tables(pg_engine)
    async with pg_engine.connect() as connection:
        rows = await connection.execute(
            text("SELECT text FROM conversation_messages ORDER BY position")
        )
        assert list(rows.scalars()) == ["Кот", "Пёс"]
    await asyncio.to_thread(migrate, postgres_url)


async def test_0018_variants_keep_messages(pg_engine, postgres_url):
    await asyncio.to_thread(downgrade, postgres_url, "0017")
    async with pg_engine.begin() as connection:
        cid = await _insert_conversation(connection)
        await connection.execute(
            text(
                "INSERT INTO conversation_messages (conversation_id, position, role, text) "
                "VALUES (:cid, 0, 'user', 'Кот')"
            ),
            {"cid": cid},
        )
    await asyncio.to_thread(migrate, postgres_url)
    rows = text("SELECT text, variants FROM conversation_messages")
    async with pg_engine.connect() as connection:
        assert [tuple(r) for r in await connection.execute(rows)] == [("Кот", None)]
    await asyncio.to_thread(downgrade, postgres_url, "0017")
    async with pg_engine.connect() as connection:
        left = await connection.execute(text("SELECT text FROM conversation_messages"))
        assert list(left.scalars()) == ["Кот"]
    await asyncio.to_thread(migrate, postgres_url)
