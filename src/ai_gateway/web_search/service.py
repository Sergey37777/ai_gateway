"""Поиск в интернете: запросы → страницы с текстом и адресами (этап 19)."""

import asyncio
import time
from dataclasses import dataclass
from itertools import chain, zip_longest

import httpx
from loguru import logger

from ai_gateway.errors import GatewayError
from ai_gateway.web_search.extract import pick, read_page
from ai_gateway.web_search.fetch import PageError, PageFetcher
from ai_gateway.web_search.searx import Hit, SearxAnswer, SearxClient

MAX_QUERIES = 4
MAX_QUERY = 200
# на десяти страницах gemma4 отвечала не вернее, но чаще ставила номер не той страницы
MAX_SOURCES = 7
# страниц открывается не больше: без предела выдача из закрытых сайтов перебиралась бы целиком
MAX_TRIES = 20
# на чтение всех страниц; одну страницу загрузчик ждёт меньше, и на замену остаётся время
READ_SECONDS = 8.0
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


@dataclass(frozen=True, slots=True)
class WebFound:
    sources: list[WebSource]
    # сколько разных страниц было в выдаче
    found: int


def _same(url: str) -> str:
    """Ключ повтора: без `www.`, `#…` и косой черты в конце."""
    parsed = httpx.URL(url).copy_with(fragment=None)
    path = parsed.raw_path.decode("ascii").rstrip("/")
    return parsed.host.removeprefix("www.") + path


def _merge(lists: list[list[Hit]]) -> list[Hit]:
    """По очереди из каждой выдачи, без повторов."""
    merged: dict[str, Hit] = {}
    for hit in chain.from_iterable(zip_longest(*lists)):
        if hit is not None:
            merged.setdefault(_same(hit.url), hit)
    return list(merged.values())


def _source(hit: Hit, text: str, date: str | None, *, full: bool) -> WebSource:
    title = hit.title[:MAX_PAGE_TITLE]
    return WebSource(hit.url, title, hit.site, hit.date or date, text, full)


class WebSearch:
    def __init__(
        self, searx: SearxClient, fetcher: PageFetcher, *, read_seconds: float = READ_SECONDS
    ) -> None:
        self._searx = searx
        self._fetcher = fetcher
        self._read_seconds = read_seconds

    async def aclose(self) -> None:
        await self._searx.aclose()
        await self._fetcher.aclose()

    async def search(self, queries: list[str], limit: int = MAX_SOURCES) -> WebFound:
        started = time.monotonic()
        answers = await self._ask(queries)
        hits = _merge([answer.hits for answer in answers])
        pages = await self._read_pages(hits[:MAX_TRIES], queries, limit)
        # места, которые занять нечем, — описаниям лучших из неоткрывшихся
        for index, hit in enumerate(hits):
            if len(pages) >= limit:
                break
            if index not in pages and hit.snippet:
                pages[index] = _source(hit, hit.snippet[:MAX_TEXT], None, full=False)
        sources = [pages[index] for index in sorted(pages)]
        # без текста запросов и адресов
        logger.info(
            "Поиск в интернете: запросов {}, найдено {}, страниц {}, прочитано {}, {:.1f} с",
            len(queries),
            len(hits),
            len(sources),
            sum(source.full for source in sources),
            time.monotonic() - started,
        )
        if not sources:
            failed = sorted({name for answer in answers for name in answer.failed})
            silent = f" Не ответили: {', '.join(failed)}." if failed else ""
            raise GatewayError(404, "web_nothing_found", f"В интернете ничего не нашлось.{silent}")
        return WebFound(sources, len(hits))

    async def _ask(self, queries: list[str]) -> list[SearxAnswer]:
        """Ответы на запросы; ошибка — только если не удался ни один."""
        asked = await asyncio.gather(
            *(self._searx.search(query) for query in queries), return_exceptions=True
        )
        answers: list[SearxAnswer] = []
        errors: list[GatewayError] = []
        for answer in asked:
            if isinstance(answer, SearxAnswer):
                answers.append(answer)
            elif isinstance(answer, GatewayError):
                errors.append(answer)
            else:
                raise answer
        if not answers:
            raise errors[0]
        return answers

    async def _read_pages(
        self, hits: list[Hit], queries: list[str], limit: int
    ) -> dict[int, WebSource]:
        """До `limit` прочитанных страниц по местам в выдаче; за неоткрывшейся — следующая."""
        pages: dict[int, WebSource] = {}
        waiting = iter(enumerate(hits))

        async def read_one() -> None:
            for index, hit in waiting:
                page = await self._read(hit, queries)
                if page is not None:
                    pages[index] = page
                    return

        try:
            async with asyncio.timeout(self._read_seconds):
                await asyncio.gather(*(read_one() for _ in range(limit)))
        except TimeoutError:
            logger.debug("Часть страниц из поиска не успела открыться")
        return pages

    async def _read(self, hit: Hit, queries: list[str]) -> WebSource | None:
        try:
            page = await asyncio.to_thread(read_page, await self._fetcher.get(hit.url))
        except PageError as error:
            logger.debug("Страница из поиска не открылась: {}", error)
            return None
        if len(page.text) < MIN_TEXT:
            return None
        return _source(hit, pick(page.text, queries, MAX_TEXT), page.date, full=True)
