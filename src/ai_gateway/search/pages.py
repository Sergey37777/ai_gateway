"""Страницы базы знаний по запросу: находки поиска, по одной на страницу (этап 18)."""

from ai_gateway.knowledge import KnowledgeStore, Page
from ai_gateway.search.service import CANDIDATES, SearchService
from ai_gateway.search.store import SourceKind

KINDS: tuple[SourceKind, ...] = ("knowledge",)


async def find_pages(
    search: SearchService, store: KnowledgeStore, query: str, limit: int
) -> list[Page]:
    """Лучшие страницы первыми; в индексе только принятые."""
    result = await search.search(query, KINDS, CANDIDATES)
    order = list(dict.fromkeys(hit.found.id for hit in result.hits))[:limit]
    pages = {page.id: page for page in await store.pages()} if order else {}
    return [pages[pid] for pid in order if pid in pages]
