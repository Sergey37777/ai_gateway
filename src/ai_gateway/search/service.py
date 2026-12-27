"""Поиск по архиву: по смыслу и по словам (этап 11)."""

import asyncio
from collections import defaultdict
from collections.abc import Collection
from dataclasses import dataclass
from typing import Literal

from loguru import logger

from ai_gateway.backends.base import EmbeddingBackend
from ai_gateway.errors import GatewayError
from ai_gateway.registry import EmbeddingSpec
from ai_gateway.search.ranking import ChunkKey, cap_per_source, fuse, is_term, word_weight
from ai_gateway.search.store import FoundChunk, SearchStore, SourceKind
from ai_gateway.search.vectors import VectorIndex

CANDIDATES = 50
PER_SOURCE = 5
# модель на процессоре загружается около секунды; дольше — ищем по словам, а не ждём
EMBED_TIMEOUT = 10.0


@dataclass(frozen=True, slots=True)
class Hit:
    found: FoundChunk
    score: float


@dataclass(frozen=True, slots=True)
class SearchResult:
    # words — модели поиска нет, она недоступна или векторы ещё не посчитаны
    mode: Literal["hybrid", "words"]
    hits: list[Hit]


class SearchService:
    def __init__(
        self, store: SearchStore, embedder: EmbeddingBackend, spec: EmbeddingSpec | None
    ) -> None:
        self._store = store
        self._embedder = embedder
        self._spec = spec
        self._index = VectorIndex()
        self._size = 0
        self._lock = asyncio.Lock()

    async def search(
        self,
        query: str,
        kinds: Collection[SourceKind] | None,
        limit: int,
        sources: Collection[int] | None = None,
    ) -> SearchResult:
        """`sources` — искать только в этих источниках: отбор до ранжирования."""
        meaning, words = await asyncio.gather(
            self._by_meaning(query, kinds, sources),
            self._store.words(query, kinds, CANDIDATES, sources),
        )
        if meaning is None:
            ranked = fuse([], words, 1.0)
        elif meaning or is_term(query):
            ranked = fuse(meaning, words, word_weight(query))
        else:
            # вопрос не по теме: случайно совпавшее слово — не ответ
            ranked = []
        chosen = cap_per_source(ranked, PER_SOURCE)[:limit]
        found = await self._store.chunks([key for key, _ in chosen])
        return SearchResult(
            mode="words" if meaning is None else "hybrid",
            # источник могли удалить между шагами
            hits=[Hit(found[key], score) for key, score in chosen if key in found],
        )

    async def _by_meaning(
        self,
        query: str,
        kinds: Collection[SourceKind] | None,
        sources: Collection[int] | None,
    ) -> list[ChunkKey] | None:
        """Ближайшие фрагменты; `None` — сравнивать нечем."""
        spec = self._spec
        if spec is None:
            return None
        try:
            async with asyncio.timeout(EMBED_TIMEOUT):
                result = await self._embedder.embed(spec, [spec.query_text(query)])
        except (GatewayError, TimeoutError) as error:
            reason = error.message if isinstance(error, GatewayError) else "нет ответа"
            logger.warning("Поиск только по словам: {}", reason)
            return None
        vector = result.vectors[0]
        async with self._lock:
            await self._refresh(spec.index_key, len(vector))
            if not len(self._index):
                return None
            # перебор большого архива — миллисекунды счёта: не в event loop
            return await asyncio.to_thread(
                self._index.nearest,
                vector,
                min_score=spec.min_score,
                kinds=kinds,
                limit=CANDIDATES,
                sources=sources,
            )

    async def _refresh(self, model: str, size: int) -> None:
        """Догружает векторы источников, которые изменились с прошлого поиска."""
        sources = await self._store.vector_sources(model)
        versions = {s.source_id: s.version for s in sources}
        known = self._index.versions if size == self._size else {}
        if versions == known and size == self._size:
            return
        changed = [sid for sid, version in versions.items() if known.get(sid) != version]
        rows: dict[int, list[tuple[int, bytes]]] = defaultdict(list)
        for row in await self._store.vectors(changed):
            rows[row.source_id].append((row.position, row.vector))
        await asyncio.to_thread(
            self._index.update,
            versions,
            {s.source_id: s.kind for s in sources},
            {sid: rows[sid] for sid in changed},
            size,
        )
        self._size = size
