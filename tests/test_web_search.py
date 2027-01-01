"""SearXNG и сборка источников: что искать, какие страницы читать, что вернуть (этап 19)."""

from typing import Any

import httpx
import pytest
from loguru import logger

from ai_gateway.errors import GatewayError
from ai_gateway.web_search.searx import SearxClient
from ai_gateway.web_search.service import WebSearch
from tests.fakes import FakeInternet, web_hit

LONG = "PostgreSQL 19 вышел осенью и принёс новое хранение строк. " * 20


async def found(net: FakeInternet, *queries: str, limit: int = 5) -> list[Any]:
    return (await net.search().search(list(queries), limit)).sources


def sites(net: FakeInternet, count: int, opening: set[int]) -> None:
    """Выдача `q`: s1…sN, открываются только `opening`."""
    net.results["q"] = [web_hit(f"https://s{n}.example/") for n in range(1, count + 1)]
    for n in opening:
        net.page(f"s{n}.example", LONG)


async def test_page_text_with_address_and_date():
    net = FakeInternet()
    net.results["postgres"] = [
        web_hit("https://www.site.example/news", "PostgreSQL 19", date="2026-11-19T00:00:00")
    ]
    net.page("www.site.example", LONG)
    (source,) = await found(net, "postgres")
    assert source.url == "https://www.site.example/news"
    assert (source.title, source.site) == ("PostgreSQL 19", "site.example")
    assert source.date == "2026-11-19"
    assert source.full and source.text.startswith("PostgreSQL 19 вышел")


async def test_unreadable_and_empty_pages_give_description():
    net = FakeInternet()
    net.results["q"] = [
        web_hit("https://closed.example/", snippet="Описание закрытой"),
        web_hit("https://empty.example/", snippet="Описание пустой"),
        web_hit("https://nothing.example/", snippet=""),
    ]
    net.page("empty.example", "Включите JavaScript")
    sources = await found(net, "q")
    assert [(s.text, s.full) for s in sources] == [
        ("Описание закрытой", False),
        ("Описание пустой", False),
    ]


async def test_queries_alternate_without_repeats():
    net = FakeInternet()
    net.results["a"] = [web_hit("https://one.example/x"), web_hit("https://two.example/")]
    net.results["b"] = [
        web_hit("https://www.one.example/x/#part"),
        web_hit("https://three.example/"),
    ]
    sources = await found(net, "a", "b")
    assert [s.site for s in sources] == ["one.example", "two.example", "three.example"]


async def test_service_addresses_are_skipped():
    net = FakeInternet()
    net.results["q"] = [
        web_hit("http:///url?q=1"),
        web_hit("https://yandex.ru/currency_converter"),
        web_hit("ftp://files.example/"),
        web_hit("https://good.example/"),
    ]
    assert [s.site for s in await found(net, "q")] == ["good.example"]


async def test_limit_and_long_text():
    net = FakeInternet()
    net.results["q"] = [web_hit(f"https://s{n}.example/") for n in range(9)]
    for n in range(9):
        net.page(f"s{n}.example", LONG * 20)
    sources = await found(net, "q", limit=3)
    assert len(sources) == 3
    assert all(1000 < len(s.text) <= 6000 for s in sources)
    assert len(net.opened) == 3


async def test_unopened_page_is_replaced():
    net = FakeInternet()
    sites(net, 5, {2, 4, 5})
    answer = await net.search().search(["q"], 3)
    assert [(s.site, s.full) for s in answer.sources] == [
        ("s2.example", True),
        ("s4.example", True),
        ("s5.example", True),
    ]
    assert len(net.opened) == 5
    assert answer.found == 5


async def test_descriptions_fill_what_is_left():
    net = FakeInternet()
    sites(net, 4, {3})
    assert [(s.site, s.full) for s in await found(net, "q", limit=3)] == [
        ("s1.example", False),
        ("s2.example", False),
        ("s3.example", True),
    ]


async def test_no_extra_pages_when_all_open():
    net = FakeInternet()
    sites(net, 9, set(range(1, 10)))
    answer = await net.search().search(["q"], 3)
    assert (len(net.opened), len(answer.sources), answer.found) == (3, 3, 9)


async def test_tries_are_limited():
    net = FakeInternet()
    sites(net, 30, set())
    assert len(await found(net, "q", limit=10)) == 10
    assert len(net.opened) == 20


async def test_hanging_sites_do_not_hold_the_answer():
    net = FakeInternet()
    sites(net, 3, {2})
    net.hanging = {"s1.example", "s3.example"}
    answer = await net.search(read_seconds=0.3).search(["q"], 3)
    assert [(s.site, s.full) for s in answer.sources] == [
        ("s1.example", False),
        ("s2.example", True),
        ("s3.example", False),
    ]


async def test_broken_query_does_not_spoil_the_others():
    net = FakeInternet()
    net.results["good"] = [web_hit("https://good.example/")]
    net.broken = {"bad", "worse"}
    assert len(await found(net, "bad", "good")) == 1
    with pytest.raises(GatewayError) as error:
        await found(net, "bad", "worse")
    assert (error.value.status_code, error.value.code) == (503, "web_search_unavailable")


async def test_one_failed_query_does_not_spoil_the_other():
    net = FakeInternet()
    net.results["good"] = [web_hit("https://good.example/")]
    assert len(await found(net, "good", "ничего")) == 1


async def test_nothing_found_names_silent_engines():
    net = FakeInternet()
    net.failed = [["google cse", "timeout"], ["yahoo", "CAPTCHA"]]
    with pytest.raises(GatewayError) as error:
        await found(net, "q")
    assert (error.value.status_code, error.value.code) == (404, "web_nothing_found")
    assert "google cse, yahoo" in error.value.message


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(403, text="Forbidden"),
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json=[]),
        None,
    ],
)
async def test_searxng_failure(answer: httpx.Response | None) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        if answer is None:
            raise httpx.ConnectError("нет")
        return answer

    searx = SearxClient("http://searxng:8080/", httpx.MockTransport(handler))
    with pytest.raises(GatewayError) as error:
        await WebSearch(searx, FakeInternet().fetcher()).search(["q"], 5)
    assert (error.value.status_code, error.value.code) == (503, "web_search_unavailable")


async def test_journal_has_no_queries_and_addresses():
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    net = FakeInternet()
    net.results["тайный вопрос"] = [web_hit("https://secret.example/", "Тайная страница")]
    await found(net, "тайный вопрос")
    logger.remove(sink)
    text = "".join(lines)
    assert "страниц" in text
    assert "тайн" not in text.lower() and "secret" not in text
