"""ORM-модели истории распознаваний и диалогов; наружу (за пределы хранилищ) строки не выходят."""

import uuid
from datetime import date, datetime
from typing import Literal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Computed,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Identity,
    Index,
    Integer,
    LargeBinary,
    SmallInteger,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TSVECTOR, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

# явный regconfig: генерируемому столбцу нужна IMMUTABLE-версия to_tsvector
SEARCH_EXPRESSION = "to_tsvector('russian'::regconfig, title || ' ' || coalesce(text, ''))"


class Base(DeclarativeBase):
    pass


class TranscriptionRow(Base):
    """Распознавание: задача в очереди и запись истории — одна сущность."""

    __tablename__ = "transcriptions"
    __table_args__ = (
        CheckConstraint(
            "status IN ('queued', 'running', 'done', 'failed', 'cancelled')",
            name="ck_transcriptions_status",
        ),
        CheckConstraint("source IN ('ui', 'api')", name="ck_transcriptions_source"),
        Index("ix_transcriptions_created", "created_at", "id"),
        Index("ix_transcriptions_search", "search", postgresql_using="gin"),
        Index(
            "ix_transcriptions_queued",
            "created_at",
            postgresql_where="status = 'queued'",
        ),
        CheckConstraint(
            "diarization_status IS NULL "
            "OR diarization_status IN ('queued', 'running', 'done', 'failed')",
            name="ck_transcriptions_diarization_status",
        ),
        Index(
            "ix_transcriptions_diarization_queued",
            "diarization_requested_at",
            postgresql_where="diarization_status = 'queued'",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    status: Mapped[str] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    filename: Mapped[str] = mapped_column(Text)
    model: Mapped[str] = mapped_column(Text)
    # {language, prompt, temperature, word_timestamps, hotwords}
    options: Mapped[dict[str, object]] = mapped_column(JSONB)
    upload_path: Mapped[str | None] = mapped_column(Text)
    audio_path: Mapped[str | None] = mapped_column(Text)
    audio_bytes: Mapped[int | None] = mapped_column(BigInteger)
    language: Mapped[str | None] = mapped_column(Text)
    duration: Mapped[float | None] = mapped_column(Float)
    text: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(SEARCH_EXPRESSION, persisted=True))
    # разметка спикеров (этап 7): вторая очередь; {num_speakers} — запрошенные параметры
    diarization_status: Mapped[str | None] = mapped_column(Text)
    diarization_error: Mapped[str | None] = mapped_column(Text)
    diarization_options: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    diarization_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    diarization_speakers: Mapped[int | None] = mapped_column(Integer)


class TranscriptionResultRow(Base):
    """Сегменты и слова (JSONB): читаются только при открытии записи."""

    __tablename__ = "transcription_results"

    transcription_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transcriptions.id", ondelete="CASCADE"),
        primary_key=True,
    )
    segments: Mapped[list[dict[str, object]]] = mapped_column(JSONB)
    words: Mapped[list[dict[str, object]] | None] = mapped_column(JSONB)
    # {model, turns: [{start, end, speaker}], names: {метка: имя}} — этап 7
    speakers: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    # правка текста (этап 8): +1 при каждой записи; {segments, words} до первой правки
    revision: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    original: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))


CONVERSATION_SEARCH = "to_tsvector('russian'::regconfig, title)"
# у tsvector предел — 1 МБ на уникальные лексемы (в байтах UTF-8): в поиск идёт начало текста,
# не больше 300 000 знаков (до 3 байт на знак); импорт приносит длинные сообщения
MESSAGE_SEARCH = "to_tsvector('russian'::regconfig, left(text, 300000))"
# поля ответа — только у assistant, картинки — только у user
MESSAGE_ROLE_FIELDS = (
    "(role = 'user' AND status IS NULL AND reasoning IS NULL AND error IS NULL "
    "AND usage IS NULL AND model IS NULL AND web IS NULL) "
    "OR (role = 'assistant' AND status IS NOT NULL AND images IS NULL)"
)


# у tsvector предел 1 МБ: в поиск идёт начало текста (документ до AIGW_MAX_DOCUMENT_MB)
DOCUMENT_SEARCH = (
    "setweight(to_tsvector('russian'::regconfig, title), 'A') || "
    "to_tsvector('russian'::regconfig, left(text, 1000000))"
)
# обычный диалог, вопрос к документу (этап 6), к записи (этап 9) или к архиву (этап 11)
CONVERSATION_DOCUMENT = (
    "(sources IS NULL AND document_id IS NULL AND transcription_id IS NULL "
    "AND quote IS NULL AND context IS NULL) "
    "OR (sources IS NULL AND document_id IS NOT NULL AND transcription_id IS NULL "
    "AND quote IS NOT NULL AND context IS NOT NULL) "
    "OR (sources IS NULL AND transcription_id IS NOT NULL AND document_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL) "
    "OR (sources IS NOT NULL AND document_id IS NULL AND transcription_id IS NULL "
    "AND quote IS NULL AND context IS NOT NULL)"
)


class DocumentRow(Base):
    """Документ (этап 6): текст Markdown или обычный; вопросы к нему — диалоги с `document_id`."""

    __tablename__ = "documents"
    __table_args__ = (
        CheckConstraint("format IN ('markdown', 'text')", name="ck_documents_format"),
        Index("ix_documents_updated", "updated_at", "id"),
        Index("ix_documents_search", "search", postgresql_using="gin"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    filename: Mapped[str] = mapped_column(Text)
    format: Mapped[str] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text)
    # length(text): список документов не читает сам текст
    chars: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(DOCUMENT_SEARCH, persisted=True))


# импортированный диалог (этап 6.3): источник и исходный id заданы вместе, пара уникальна
CONVERSATION_IMPORT = (
    "(import_source IS NULL AND import_id IS NULL) "
    "OR (import_source IS NOT NULL AND import_id IS NOT NULL)"
)
IMPORT_UNIQUE = "ux_conversations_import"


class ConversationRow(Base):
    """Диалог чата (этап 5); сообщения — `ConversationMessageRow`."""

    __tablename__ = "conversations"
    __table_args__ = (
        Index("ix_conversations_updated", "updated_at", "id"),
        Index("ix_conversations_search", "search", postgresql_using="gin"),
        Index("ix_conversations_document", "document_id", "updated_at", "id"),
        Index("ix_conversations_transcription", "transcription_id", "updated_at", "id"),
        CheckConstraint(CONVERSATION_DOCUMENT, name="ck_conversations_document"),
        CheckConstraint(CONVERSATION_IMPORT, name="ck_conversations_import"),
        Index(IMPORT_UNIQUE, "import_source", "import_id", unique=True),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    # {model, system_prompt, temperature, max_tokens, reasoning_effort}
    settings: Mapped[dict[str, object]] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(CONVERSATION_SEARCH, persisted=True))
    # вопрос к документу (этап 6): документ, выделенный фрагмент и снимок контекста для модели
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE")
    )
    quote: Mapped[str | None] = mapped_column(Text)
    context: Mapped[str | None] = mapped_column(Text)
    # вопрос к записи (этап 9): расшифровка или заметки по ней — в `context`
    transcription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE")
    )
    # вопрос к архиву (этап 11): найденные фрагменты; остаются и после удаления источника
    sources: Mapped[list[dict[str, object]] | None] = mapped_column(JSONB(none_as_null=True))
    import_source: Mapped[str | None] = mapped_column(Text)
    import_id: Mapped[str | None] = mapped_column(Text)


class ConversationMessageRow(Base):
    """Сообщение диалога; позиции плотные: 0, 1, 2…"""

    __tablename__ = "conversation_messages"
    __table_args__ = (
        CheckConstraint("role IN ('user', 'assistant')", name="ck_conversation_messages_role"),
        CheckConstraint(
            "status IN ('done', 'stopped', 'error')", name="ck_conversation_messages_status"
        ),
        CheckConstraint(MESSAGE_ROLE_FIELDS, name="ck_conversation_messages_role_fields"),
        Index("ix_conversation_messages_search", "search", postgresql_using="gin"),
    )

    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("conversations.id", ondelete="CASCADE"),
        primary_key=True,
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    role: Mapped[str] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text)
    # [{name, data_url}]
    images: Mapped[list[dict[str, object]] | None] = mapped_column(JSONB)
    reasoning: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    # {prompt_tokens, completion_tokens}
    usage: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    model: Mapped[str | None] = mapped_column(Text)
    # ответ по интернету (этап 19): {queries, sources}
    web: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    # другие варианты сообщения с их продолжениями (этап 20): {index, others: [[сообщение…]…]}
    variants: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(MESSAGE_SEARCH, persisted=True))


class InstalledModelRow(Base):
    """Чат-модель, установленная из каталога (этап 12); дополняет `models.yaml`."""

    __tablename__ = "installed_models"
    __table_args__ = (
        CheckConstraint("context_length >= 2048", name="ck_installed_models_context"),
    )

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    # hf.co/автор/репозиторий:квант или имя модели Ollama
    source: Mapped[str] = mapped_column(Text)
    # производная модель Ollama с закреплённым окном
    ollama_model: Mapped[str] = mapped_column(Text)
    context_length: Mapped[int] = mapped_column(Integer)
    max_context_length: Mapped[int | None] = mapped_column(Integer)
    size_bytes: Mapped[int] = mapped_column(BigInteger)
    # сколько модель должна занять целиком в видеопамяти: замер меньше — часть ушла в RAM
    expected_bytes: Mapped[int | None] = mapped_column(BigInteger)
    # замер (`check`): прирост занятой видеопамяти и скорость; NULL — не проверяли
    vram_mb: Mapped[int | None] = mapped_column(Integer)
    tokens_per_second: Mapped[float | None] = mapped_column(Float)
    check_error: Mapped[str | None] = mapped_column(Text)
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class CloudModelRow(Base):
    """Облачная чат-модель (этап 13); ключ провайдера в БД не хранится."""

    __tablename__ = "cloud_models"

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    # имя у OpenRouter: автор/модель
    model: Mapped[str] = mapped_column(Text)
    title: Mapped[str] = mapped_column(Text)
    context_length: Mapped[int] = mapped_column(Integer)
    # USD за миллион токенов на момент добавления
    input_price: Mapped[float] = mapped_column(Float)
    output_price: Mapped[float] = mapped_column(Float)
    vision: Mapped[bool] = mapped_column(Boolean)
    # уровни рассуждений; NULL — каталог их не называет или ещё не спрашивали
    efforts: Mapped[list[str] | None] = mapped_column(ARRAY(Text))
    default_effort: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GatewayRow(Base):
    """Сторонний шлюз (этап 14); ключ в БД не хранится."""

    __tablename__ = "gateways"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    name: Mapped[str] = mapped_column(Text, unique=True)
    url: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class GatewayModelRow(Base):
    """Чат-модель стороннего шлюза."""

    __tablename__ = "gateway_models"

    name: Mapped[str] = mapped_column(Text, primary_key=True)
    gateway_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("gateways.id", ondelete="CASCADE"), index=True
    )
    # имя у шлюза
    model: Mapped[str] = mapped_column(Text)
    context_length: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


CHUNK_SEARCH = "to_tsvector('russian'::regconfig, caption || ' ' || text)"


class SearchSourceRow(Base):
    """Проиндексированный источник (этап 11): ровно одна из четырёх ссылок."""

    __tablename__ = "search_sources"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id, knowledge_id) = 1",
            name="ck_search_sources_one",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    transcription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE"), unique=True
    )
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), unique=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), unique=True
    )
    # принятая страница базы знаний (этап 18)
    knowledge_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("knowledge_pages.id", ondelete="CASCADE"), unique=True
    )
    # состояние источника, по которому построен индекс; не совпало — источник изменился
    fingerprint: Mapped[str] = mapped_column(Text)
    # чьи векторы у фрагментов (`EmbeddingSpec.index_key`); NULL — только тексты
    model: Mapped[str | None] = mapped_column(Text)
    error: Mapped[str | None] = mapped_column(Text)
    indexed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class SearchChunkRow(Base):
    """Фрагмент источника: текст, место в источнике и вектор (float32, нормированный)."""

    __tablename__ = "search_chunks"
    __table_args__ = (Index("ix_search_chunks_search", "search", postgresql_using="gin"),)

    source_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey("search_sources.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer, primary_key=True)
    text: Mapped[str] = mapped_column(Text)
    caption: Mapped[str] = mapped_column(Text)
    vector: Mapped[bytes | None] = mapped_column(LargeBinary)
    start_at: Mapped[float | None] = mapped_column(Float)
    end_at: Mapped[float | None] = mapped_column(Float)
    char_start: Mapped[int | None] = mapped_column(Integer)
    char_end: Mapped[int | None] = mapped_column(Integer)
    message: Mapped[int | None] = mapped_column(Integer)
    speakers: Mapped[list[str]] = mapped_column(JSONB)
    search: Mapped[str] = mapped_column(TSVECTOR, Computed(CHUNK_SEARCH, persisted=True))


class AgentAccessRow(Base):
    """Материал открыт ИИ-агентам (этап 15); нет строки — закрыт. Ровно одна из трёх ссылок."""

    __tablename__ = "agent_access"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id) = 1",
            name="ck_agent_access_one",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    transcription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE"), unique=True
    )
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), unique=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), unique=True
    )


class ProjectRow(Base):
    """Проект (этап 16): общие подсказка, указания и модель для материалов одной темы."""

    __tablename__ = "projects"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    name: Mapped[str] = mapped_column(Text)
    hint: Mapped[str] = mapped_column(Text, server_default="")
    instructions: Mapped[str] = mapped_column(Text, server_default="")
    model: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ProjectItemRow(Base):
    """Материал проекта: ровно одна из трёх ссылок; материал — не больше чем в одном проекте."""

    __tablename__ = "project_items"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(transcription_id, document_id, conversation_id) = 1",
            name="ck_project_items_one",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    project_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    transcription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE"), unique=True
    )
    document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), unique=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("conversations.id", ondelete="CASCADE"), unique=True
    )


class ActionItemRow(Base):
    """Задача или решение (этап 17): принадлежит либо записи, либо проекту."""

    __tablename__ = "action_items"
    __table_args__ = (
        CheckConstraint(
            "num_nonnulls(transcription_id, project_id) = 1", name="ck_action_items_one"
        ),
        CheckConstraint("kind IN ('task', 'decision')", name="ck_action_items_kind"),
        CheckConstraint(
            "status IN ('proposed', 'open', 'done', 'rejected')", name="ck_action_items_status"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    # порядок появления
    number: Mapped[int] = mapped_column(BigInteger, Identity())
    transcription_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE"), index=True
    )
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="CASCADE"), index=True
    )
    kind: Mapped[Literal["task", "decision"]] = mapped_column(Text)
    status: Mapped[Literal["proposed", "open", "done", "rejected"]] = mapped_column(Text)
    text: Mapped[str] = mapped_column(Text)
    owner: Mapped[str] = mapped_column(Text, server_default="")
    due: Mapped[str] = mapped_column(Text, server_default="")
    due_date: Mapped[date | None] = mapped_column(Date)
    start_at: Mapped[float | None] = mapped_column(Float)
    original: Mapped[str] = mapped_column(Text, server_default="")
    source: Mapped[str] = mapped_column(Text, server_default="")


class ActionScanRow(Base):
    """Когда в записи искали задачи; нет строки — не искали."""

    __tablename__ = "action_scans"

    transcription_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transcriptions.id", ondelete="CASCADE"), primary_key=True
    )
    scanned_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class KnowledgePageRow(Base):
    """Принятая страница базы знаний (этап 18)."""

    __tablename__ = "knowledge_pages"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    sections: Mapped[dict[str, str]] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(Integer)
    project_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("projects.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class KnowledgeVersionRow(Base):
    """Текст страницы в каждой её версии, включая нынешнюю."""

    __tablename__ = "knowledge_versions"

    page_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("knowledge_pages.id", ondelete="CASCADE"), primary_key=True
    )
    revision: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    sections: Mapped[dict[str, str]] = mapped_column(JSONB)
    # пусто — правил пользователь
    author: Mapped[str] = mapped_column(Text, server_default="")
    reason: Mapped[str] = mapped_column(Text, server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class KnowledgeProposalRow(Base):
    """Предложение агента: новая страница (`page_id` пуст) или изменённые разделы прежней."""

    __tablename__ = "knowledge_proposals"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    # порядок появления
    number: Mapped[int] = mapped_column(BigInteger, Identity())
    page_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("knowledge_pages.id", ondelete="CASCADE"), index=True
    )
    base_revision: Mapped[int | None] = mapped_column(Integer)
    # NULL — название прежнее
    title: Mapped[str | None] = mapped_column(Text)
    sections: Mapped[dict[str, str]] = mapped_column(JSONB)
    author: Mapped[str] = mapped_column(Text, server_default="")
    reason: Mapped[str] = mapped_column(Text, server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class WebAccessRow(Base):
    """Открыт ли поиск в интернете агентам (этап 19); строка одна."""

    __tablename__ = "web_access"
    __table_args__ = (CheckConstraint("id = 1", name="ck_web_access_one"),)

    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True, autoincrement=False)
    agents: Mapped[bool] = mapped_column(Boolean)
