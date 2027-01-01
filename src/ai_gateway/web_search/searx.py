"""Клиент SearXNG: адреса и описания страниц по запросу (этап 19)."""

import re
from dataclasses import dataclass, field

import httpx

from ai_gateway.errors import GatewayError

# сам SearXNG ждёт поисковики не дольше 3 секунд (searxng/settings.yml)
SECONDS = 15.0
# под этими именами поисковик отдаёт не сайты, а свои врезки: курсы валют, ответы нейросети
SERVICE_HOSTS = frozenset({"yandex.ru", "ya.ru"})
# длиннее — не адрес статьи, а ссылка с целым состоянием страницы
MAX_URL = 2000
_DATE = re.compile(r"(?:19|20)\d\d-\d\d-\d\d")


@dataclass(frozen=True, slots=True)
class Hit:
    url: str
    site: str
    title: str
    snippet: str
    # ГГГГ-ММ-ДД
    date: str | None


@dataclass(frozen=True, slots=True)
class SearxAnswer:
    hits: list[Hit] = field(default_factory=list)
    # поисковики, которые не ответили
    failed: list[str] = field(default_factory=list)


def unavailable() -> GatewayError:
    return GatewayError(
        503,
        "web_search_unavailable",
        "Поиск в интернете не отвечает. Проверьте, что контейнер searxng запущен",
    )


def _text(value: object) -> str:
    return " ".join(value.replace("\x00", "").split()) if isinstance(value, str) else ""


def _hit(value: object) -> Hit | None:
    if not isinstance(value, dict):
        return None
    try:
        url = httpx.URL(_text(value.get("url")))
    except httpx.InvalidURL:
        return None
    site = url.host.removeprefix("www.")
    bad = url.scheme not in ("http", "https") or not site or len(str(url)) > MAX_URL
    if bad or site in SERVICE_HOSTS:
        return None
    date = _DATE.match(_text(value.get("publishedDate")))
    return Hit(
        url=str(url),
        site=site,
        title=_text(value.get("title")) or site,
        snippet=_text(value.get("content")),
        date=None if date is None else date[0],
    )


def _list(value: object) -> list[object]:
    return value if isinstance(value, list) else []


class SearxClient:
    def __init__(self, url: str, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._client = httpx.AsyncClient(
            base_url=url.rstrip("/"), timeout=SECONDS, transport=transport, trust_env=False
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    async def search(self, query: str) -> SearxAnswer:
        """Сеть, отказ и неожиданный ответ — 503 `web_search_unavailable`."""
        try:
            response = await self._client.get("/search", params={"q": query, "format": "json"})
            response.raise_for_status()
            data: object = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise unavailable() from error
        if not isinstance(data, dict):
            raise unavailable()
        hits = [hit for item in _list(data.get("results")) if (hit := _hit(item)) is not None]
        silent = _list(data.get("unresponsive_engines"))
        failed = [_text(item[0]) for item in silent if isinstance(item, list) and item]
        return SearxAnswer(hits, failed)
