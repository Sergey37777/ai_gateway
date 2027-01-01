"""Загрузка найденных страниц: домашняя сеть закрыта, размер и время ограничены (этап 19)."""

import asyncio
import re
from collections.abc import Callable

import httpx
import pytest

from ai_gateway.web_search.fetch import PORTS, Networks, PageError, PageFetcher, parse_networks

PUBLIC = "93.184.216.34"
HTML = {"Content-Type": "text/html; charset=utf-8"}
Handler = Callable[[httpx.Request], httpx.Response]


class Web:
    """Интернет для теста: имена → адреса и ответы; запоминает, куда соединялись."""

    def __init__(self, handler: Handler | None = None, **names: list[str]) -> None:
        self.names = {name.replace("_", "."): found for name, found in names.items()}
        self.requests: list[httpx.Request] = []
        self._handler = handler or (lambda _r: httpx.Response(200, headers=HTML, text="<p>ок</p>"))

    async def resolve(self, host: str) -> list[str]:
        if re.fullmatch(r"[\d.]+", host) and host not in self.names:
            return [host]
        return self.names.get(host, [] if ":" in host else [PUBLIC])

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._handler(request)

    def fetcher(self, allowed: Networks = ()) -> PageFetcher:
        client = httpx.AsyncClient(transport=httpx.MockTransport(self._handle))
        return PageFetcher(client, self.resolve, allowed=allowed)


@pytest.mark.parametrize(
    "url",
    [
        "http://127.0.0.1/",
        "http://10.0.0.5/",
        "http://192.168.1.1/",
        "http://169.254.169.254/latest/meta-data",
        "http://100.64.0.1/",
        "http://0.0.0.0/",
        "http://224.0.0.1/",
        "http://[::1]/",
        "http://[::ffff:192.168.1.1]/",
        "http://2130706433/",
        "http://site.example:8000/",
        "http://user:pass@site.example/",
        "file:///etc/passwd",
        "ftp://site.example/",
        "http://",
    ],
)
async def test_forbidden_address_is_not_opened(url: str) -> None:
    web = Web()
    web.names["2130706433"] = ["127.0.0.1"]
    with pytest.raises(PageError):
        await web.fetcher().get(url)
    assert web.requests == []


async def test_name_with_any_private_address_is_refused():
    web = Web(evil_example=[PUBLIC, "192.168.1.1"])
    with pytest.raises(PageError):
        await web.fetcher().get("https://evil.example/")
    assert web.requests == []


async def test_allowed_network_opens_only_itself():
    # роутер с туннелем отвечает на часть имён служебными адресами
    web = Web(tunnel_example=["198.18.0.10"], router_example=["192.168.1.1"])
    with pytest.raises(PageError):
        await web.fetcher().get("https://tunnel.example/")
    fetcher = web.fetcher(allowed=parse_networks("198.18.0.0/15"))
    await fetcher.get("https://tunnel.example/")
    with pytest.raises(PageError):
        await fetcher.get("https://router.example/")
    assert len(web.requests) == 1


def test_networks_setting():
    assert parse_networks("") == ()
    assert [str(n) for n in parse_networks("198.18.0.0/15, 10.1.0.0/16")] == [
        "198.18.0.0/15",
        "10.1.0.0/16",
    ]
    with pytest.raises(ValueError):
        parse_networks("дом")


async def test_connects_to_the_checked_address():
    web = Web()
    page = await web.fetcher().get("https://site.example/a?b=1")
    (request,) = web.requests
    assert str(request.url) == f"https://{PUBLIC}/a?b=1"
    assert request.headers["host"] == "site.example"
    assert request.extensions["sni_hostname"] == "site.example"
    assert page.body == "<p>ок</p>".encode() and page.charset == "utf-8" and page.html


async def test_redirect_to_home_network_is_refused():
    web = Web(
        lambda _r: httpx.Response(302, headers={"Location": "http://router.example/"}),
        router_example=["192.168.1.1"],
    )
    with pytest.raises(PageError):
        await web.fetcher().get("https://site.example/")
    assert len(web.requests) == 1


async def test_redirect_is_followed_relative_to_the_name():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/":
            return httpx.Response(301, headers={"Location": "/new"})
        return httpx.Response(200, headers=HTML, text="новое")

    web = Web(handler)
    page = await web.fetcher().get("https://site.example/")
    assert page.body.decode() == "новое"
    assert web.requests[1].headers["host"] == "site.example"


async def test_endless_redirects_stop():
    web = Web(lambda _r: httpx.Response(302, headers={"Location": "/again"}))
    with pytest.raises(PageError):
        await web.fetcher().get("https://site.example/")
    assert len(web.requests) == 6


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(403, headers=HTML, text="нельзя"),
        httpx.Response(200, headers={"Content-Type": "application/pdf"}, content=b"%PDF"),
        httpx.Response(200, headers=HTML, content=b"x" * (2 * 1024 * 1024 + 1)),
        httpx.Response(302),
    ],
)
async def test_unsuitable_answer(response: httpx.Response) -> None:
    with pytest.raises(PageError):
        await Web(lambda _r: response).fetcher().get("https://site.example/")


async def test_slow_page_is_dropped():
    async def slow(_request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        raise AssertionError("не должны дождаться")

    client = httpx.AsyncClient(transport=httpx.MockTransport(slow))
    with pytest.raises(PageError):
        await PageFetcher(client, Web().resolve, seconds=0.05).get("https://site.example/")


async def test_connection_failure_is_a_page_error():
    def broken(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("нет")

    with pytest.raises(PageError):
        await Web(broken).fetcher().get("https://site.example/")


async def test_unknown_name_is_a_page_error():
    with pytest.raises(PageError):
        await Web(none_example=[]).fetcher().get("https://none.example/")


async def test_sites_on_one_address_do_not_share_a_connection():
    # за CDN у разных сайтов один адрес: чужое соединение — без проверки сертификата этого сайта
    opened = 0

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        nonlocal opened
        opened += 1
        while await reader.readuntil(b"\r\n\r\n"):
            writer.write(
                b"HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 2\r\n\r\nok"
            )
            await writer.drain()

    async def resolve(_host: str) -> list[str]:
        return ["127.0.0.1"]

    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    fetcher = PageFetcher(resolve=resolve, allowed=parse_networks("127.0.0.0/8"))
    with pytest.MonkeyPatch.context() as patch:
        patch.setitem(PORTS, "http", port)
        await fetcher.get(f"http://one.example:{port}/")
        await fetcher.get(f"http://two.example:{port}/")
    await fetcher.aclose()
    server.close()
    assert opened == 2


async def test_cyrillic_name_is_resolved_as_it_is_sent():
    asked: list[str] = []

    async def resolve(host: str) -> list[str]:
        asked.append(host)
        return [PUBLIC]

    web = Web()
    client = httpx.AsyncClient(transport=httpx.MockTransport(web._handle))
    await PageFetcher(client, resolve).get("https://пример.рф/")
    assert asked == ["xn--e1afmkfd.xn--p1ai"] == [web.requests[0].headers["host"]]


async def test_sites_do_not_learn_which_program_reads_them():
    web = Web()
    client = httpx.AsyncClient(transport=httpx.MockTransport(web._handle))

    async def resolve(_host: str) -> list[str]:
        return [PUBLIC]

    await PageFetcher(client, resolve).get("https://site.example/")
    agent = web.requests[0].headers["user-agent"]
    # робот назван роботом, но без имени проекта
    assert "compatible" in agent and "gateway" not in agent
