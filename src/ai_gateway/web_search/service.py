"""Поиск в интернете: запросы → страницы с текстом и адресами (этап 19)."""

import asyncio
import time
from dataclasses import dataclass
from itertools import chain, zip_longest

import httpx
from loguru import logger

from ai_gateway.errors import GatewayError
from ai_gateway.web_search.extract import PageText, pick, read_page
from ai_gateway.web_search.fetch import PageError, PageFetcher
from ai_gateway.web_search.searx import Hit, SearxClient

MAX_QUERIES = 2
MAX_QUERY = 200
MAX_SOURCES = 5
MAX_TEXT = 6000
# короче — скорее заглушка «включите JavaScript», чем статья
MIN_TEXT = 300
MAX_PAGE_TITLE = 300


@dataclass(frozen=True, slots=True)
class WebSource:
    url: str
    title: str
    site: str
    date: str | None
    text: str
    # иначе страница не открылась, и `text` — описание из поисковика
    full: bool


def _same(url: str) -> str:
    """Ключ повтора: без `www.`, `#…` и косой черты в конце."""
    parsed = httpx.URL(url).copy_with(fragment=None)
    path = parsed.raw_path.decode("ascii").rstrip("/")
    return parsed.host.removeprefix("www.") + path


def _merge(lists: list[list[Hit]], limit: int) -> list[Hit]:
    """По очереди из каждой выдачи, без повторов."""
    merged: dict[str, Hit] = {}
    for hit in chain.from_iterable(zip_longest(*lists)):
        if hit is not None:
            merged.setdefault(_same(hit.url), hit)
    return list(merged.values())[:limit]


class WebSearch:
    def __init__(self, searx: SearxClient, fetcher: PageFetcher) -> None:
        self._searx = searx
        self._fetcher = fetcher

    async def aclose(self) -> None:
        await self._searx.aclose()
        await self._fetcher.aclose()

    async def search(self, queries: list[str], limit: int = MAX_SOURCES) -> list[WebSource]:
        started = time.monotonic()
        answers = await asyncio.gather(*(self._searx.search(query) for query in queries))
        hits = _merge([answer.hits for answer in answers], limit)
        read = await asyncio.gather(*(self._read(hit, queries) for hit in hits))
        sources = [source for source in read if source is not None]
        # без текста запросов и адресов
        logger.info(
            "Поиск в интернете: запросов {}, страниц {}, прочитано {}, {:.1f} с",
            len(queries),
            len(sources),
            sum(source.full for source in sources),
            time.monotonic() - started,
        )
        if not sources:
            failed = sorted({name for answer in answers for name in answer.failed})
            silent = f" Не ответили: {', '.join(failed)}." if failed else ""
            raise GatewayError(404, "web_nothing_found", f"В интернете ничего не нашлось.{silent}")
        return sources

    async def _read(self, hit: Hit, queries: list[str]) -> WebSource | None:
        page = PageText("", None)
        try:
            page = await asyncio.to_thread(read_page, await self._fetcher.get(hit.url))
        except PageError as error:
            logger.debug("Страница из поиска не открылась: {}", error)
        full = len(page.text) >= MIN_TEXT
        text = pick(page.text, queries, MAX_TEXT) if full else hit.snippet[:MAX_TEXT]
        if not text:
            return None
        date = hit.date or page.date
        return WebSource(hit.url, hit.title[:MAX_PAGE_TITLE], hit.site, date, text, full)
