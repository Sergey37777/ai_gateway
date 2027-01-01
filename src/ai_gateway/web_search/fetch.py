"""Загрузка страницы из поиска: только внешние адреса, с пределами размера и времени (этап 19).

Адрес страницы выбирает чужой сайт, поэтому имя проверяется до соединения и на каждом
перенаправлении, а соединение идёт с проверенным IP: повторный запрос DNS мог бы вернуть роутер.
"""

import asyncio
import ipaddress
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import httpx

MAX_BYTES = 2 * 1024 * 1024
# из 80 страниц за 5 секунд открылись 55, после шестой — ни одной
MAX_SECONDS = 5.0
MAX_REDIRECTS = 5
PORTS = {"http": 80, "https": 443}
HTML_TYPES = ("text/html", "application/xhtml+xml")
HEADERS = {
    # робот назван роботом, имя общее; сайт, который роботов не пускает, останется с описанием
    "User-Agent": "Mozilla/5.0 (compatible; page-reader)",
    # text/plain не просим: часть сайтов тогда отдаёт Markdown вместо страницы
    "Accept": "text/html,application/xhtml+xml,*/*;q=0.5",
    "Accept-Language": "ru,en;q=0.8",
    "Accept-Encoding": "gzip, deflate",
}

Networks = tuple[ipaddress.IPv4Network, ...]
Resolver = Callable[[str], Awaitable[list[str]]]


class PageError(Exception):
    """Страница не открылась; адреса в тексте нет — он может попасть в журнал."""


@dataclass(frozen=True, slots=True)
class FetchedPage:
    body: bytes
    # кодировка из заголовка ответа
    charset: str | None
    # иначе — простой текст
    html: bool


async def resolve_ipv4(host: str) -> list[str]:
    """Адреса имени. Только IPv4: в IPv6 частный адрес можно спрятать во внешнем."""
    loop = asyncio.get_running_loop()
    try:
        found = await loop.getaddrinfo(host, None, family=socket.AF_INET, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        return []
    return [str(address[0]) for *_, address in found]


def parse_networks(value: str) -> Networks:
    """`AIGW_SEARCH_ALLOWED_NETWORKS`: сети через запятую; негодная — `ValueError` при старте."""
    return tuple(ipaddress.IPv4Network(part.strip()) for part in value.split(",") if part.strip())


def _is_open(address: str, allowed: Networks) -> bool:
    try:
        ip = ipaddress.IPv4Address(address)
    except ValueError:
        return False
    if any(ip in network for network in allowed):
        return True
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def _parse(url: str | httpx.URL) -> httpx.URL:
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, TypeError) as error:
        raise PageError("неверный адрес") from error
    port = PORTS.get(parsed.scheme)
    if port is None or not parsed.host or parsed.userinfo or (parsed.port or port) != port:
        raise PageError("адрес не открывается")
    return parsed


class PageFetcher:
    """Открывает страницы; внедрённый клиент и `resolve` — для тестов."""

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        resolve: Resolver = resolve_ipv4,
        *,
        seconds: float = MAX_SECONDS,
        allowed: Networks = (),
    ) -> None:
        # прокси из окружения сам разрешал бы имена — мимо проверки. Соединения не переиспользуются:
        # адрес у сайтов за CDN общий, а сертификат проверен только для первого
        self._client = client or httpx.AsyncClient(
            trust_env=False, timeout=seconds, limits=httpx.Limits(max_keepalive_connections=0)
        )
        self._resolve = resolve
        self._seconds = seconds
        # сети, которые открывать можно, хотя они и не внешние
        self._allowed = allowed

    async def aclose(self) -> None:
        await self._client.aclose()

    async def get(self, url: str) -> FetchedPage:
        try:
            async with asyncio.timeout(self._seconds):
                return await self._follow(_parse(url))
        except TimeoutError as error:
            raise PageError("страница не ответила вовремя") from error
        except (httpx.HTTPError, httpx.InvalidURL) as error:
            raise PageError(type(error).__name__) from error

    async def _follow(self, url: httpx.URL) -> FetchedPage:
        for _ in range(MAX_REDIRECTS + 1):
            answer = await self._open(url)
            if isinstance(answer, FetchedPage):
                return answer
            url = _parse(url.join(answer))
        raise PageError("слишком много перенаправлений")

    async def _open(self, url: httpx.URL) -> FetchedPage | str:
        """Страница или адрес перенаправления."""
        host = url.raw_host.decode("ascii")
        addresses = await self._resolve(host)
        if not addresses or not all(_is_open(a, self._allowed) for a in addresses):
            raise PageError("адрес не открывается")
        request = self._client.build_request(
            "GET",
            url.copy_with(host=addresses[0]),
            headers={**HEADERS, "Host": url.netloc.decode("ascii")},
            extensions={"sni_hostname": host},
        )
        # cookies одного сайта другому не нужны, да и следующему запросу тоже
        self._client.cookies.clear()
        response = await self._client.send(request, stream=True, follow_redirects=False)
        try:
            return await _read(response)
        finally:
            await response.aclose()


async def _read(response: httpx.Response) -> FetchedPage | str:
    if response.has_redirect_location:
        return response.headers["Location"]
    if response.status_code != 200:
        raise PageError(f"HTTP {response.status_code}")
    kind = response.headers.get("Content-Type", "").partition(";")[0].strip().lower()
    if kind not in (*HTML_TYPES, "text/plain"):
        raise PageError("не страница")
    body = bytearray()
    async for part in response.aiter_bytes():
        body += part
        if len(body) > MAX_BYTES:
            raise PageError("страница слишком большая")
    return FetchedPage(bytes(body), response.charset_encoding, kind != "text/plain")
