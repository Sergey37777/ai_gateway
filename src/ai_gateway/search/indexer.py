"""Фоновая индексация архива для поиска: сверка по отпечаткам, по одному источнику (этап 11)."""

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from loguru import logger

from ai_gateway.backends.base import EmbeddingBackend
from ai_gateway.conversations import ConversationStore
from ai_gateway.documents import DocumentStore
from ai_gateway.errors import GatewayError
from ai_gateway.knowledge import KnowledgeStore, render
from ai_gateway.registry import EmbeddingSpec
from ai_gateway.search.chunks import (
    Chunk,
    conversation_chunks,
    document_chunks,
    transcription_chunks,
)
from ai_gateway.search.store import IndexStatus, SearchStore, StaleSource
from ai_gateway.store import TranscriptionStore

INTERVAL = 30.0
# автосохранение пишет документ каждые секунды: ждём, пока правка закончится
QUIET = timedelta(seconds=60)
RETRY_MODEL = timedelta(seconds=60)
RETRY_SOURCE = timedelta(minutes=10)
BATCH = 32


class Indexer:
    def __init__(
        self,
        store: SearchStore,
        records: TranscriptionStore,
        documents: DocumentStore,
        conversations: ConversationStore,
        embedder: EmbeddingBackend,
        spec: EmbeddingSpec | None,
        *,
        knowledge: KnowledgeStore,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
        interval: float = INTERVAL,
    ) -> None:
        self._store = store
        self._records = records
        self._documents = documents
        self._conversations = conversations
        self._knowledge = knowledge
        self._embedder = embedder
        self._spec = spec
        self._now = now
        self._interval = interval
        # модель недоступна: до этого времени индексируются только тексты
        self._paused_until: datetime | None = None

    @property
    def available(self) -> bool:
        """Отвечала ли модель при последней попытке."""
        return self._paused_until is None

    async def run(self) -> None:
        while True:
            worked = False
            try:
                worked = await self.step()
            except GatewayError as error:
                logger.warning("Индексация поиска отложена: {}", error.message)
            except Exception:
                logger.exception("Индексация поиска: ошибка")
            if not worked:
                await asyncio.sleep(self._interval)

    async def status(self) -> IndexStatus:
        return await self._store.status(None if self._spec is None else self._spec.index_key)

    async def step(self) -> bool:
        """Индексирует один источник; `False` — делать нечего или сейчас нельзя."""
        counts = await self._records.counts()
        if counts.get("queued", 0) or counts.get("running", 0):
            return False
        now = self._now()
        paused = self._paused_until is not None and now < self._paused_until
        spec = None if paused else self._spec
        found = await self._store.stale(
            model=None if spec is None else spec.index_key,
            quiet_before=now - QUIET,
            retry_before=now - RETRY_SOURCE,
            limit=1,
        )
        if not found:
            if spec is not None:
                # считать нечего: прошлый сбой модели больше ничего не задерживает
                self._paused_until = None
            return False
        await self._index(found[0], spec)
        return True

    async def _index(self, source: StaleSource, spec: EmbeddingSpec | None) -> None:
        chunks: list[Chunk] = []
        vectors: list[list[float]] | None = None
        error: str | None = None
        try:
            chunks = await self._chunks(source)
            if spec is not None:
                vectors = await self._embed(spec, chunks)
        except GatewayError as failure:
            if failure.code == "database_unavailable":
                raise
            if failure.status_code == 503:
                # дело в модели, а не в источнике: тексты сохраняем, векторы досчитаем потом
                logger.warning("Модель поиска недоступна: {}", failure.message)
                self._paused_until = self._now() + RETRY_MODEL
                if source.known:
                    return
                spec = None
            else:
                error = failure.message
        except Exception as failure:  # noqa: BLE001 — один битый источник не останавливает остальные
            # тип без текста: в сообщении может быть содержимое источника
            logger.error("Поиск: {} {}: {}", source.kind, source.id, type(failure).__name__)
            error = "Не удалось разобрать содержимое"
        stored = await self._store.replace(
            source,
            model=None if spec is None else spec.index_key,
            chunks=chunks,
            vectors=vectors,
            at=self._now(),
            error=error,
        )
        if stored:
            logger.info("Поиск: {} {} — фрагментов {}", source.kind, source.id, len(chunks))

    async def _chunks(self, source: StaleSource) -> list[Chunk]:
        """Фрагменты источника; удалённый — пустой список (запись в индекс не пройдёт)."""
        # деление длинного источника — в потоке: event loop не блокировать
        if source.kind == "transcription":
            result = await self._records.get_result(source.id)
            if result is None:
                return []
            speakers = await self._records.get_speakers(source.id)
            return await asyncio.to_thread(transcription_chunks, source.title, result, speakers)
        if source.kind == "document":
            document = await self._documents.get(source.id)
            if document is None:
                return []
            return await asyncio.to_thread(
                document_chunks, source.title, document.meta.format, document.text
            )
        if source.kind == "knowledge":
            page = await self._knowledge.page(source.id)
            if page is None:
                return []
            text = render(page.title, page.sections)
            return await asyncio.to_thread(document_chunks, source.title, "markdown", text)
        dialog = await self._conversations.get(source.id)
        if dialog is None:
            return []
        return await asyncio.to_thread(conversation_chunks, source.title, dialog.messages)

    async def _embed(self, spec: EmbeddingSpec, chunks: list[Chunk]) -> list[list[float]]:
        texts = [spec.document_text(c.caption, c.text) for c in chunks]
        vectors: list[list[float]] = []
        for start in range(0, len(texts), BATCH):
            vectors += (await self._embedder.embed(spec, texts[start : start + BATCH])).vectors
        self._paused_until = None
        return vectors
