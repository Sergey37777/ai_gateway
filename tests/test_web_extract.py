"""Основной текст страницы и выбор кусков под запрос (этап 19)."""

import time

import pytest

from ai_gateway.web_search.extract import pick, read_page
from ai_gateway.web_search.fetch import FetchedPage

BODY = "".join(
    f"<p>Абзац номер {n}: PostgreSQL научился новому способу хранить строки, и это заметно.</p>"
    for n in range(12)
)


def html(body: str, head: str = "") -> str:
    return (
        f"<html><head><title>Статья</title>{head}</head><body>"
        f"<nav><a href='/'>Главная</a> <a href='/shop'>Магазин</a></nav>"
        f"<article><h1>Что нового</h1>{body}</article>"
        f"<footer>Все права защищены</footer></body></html>"
    )


def test_main_text_without_menu():
    page = read_page(FetchedPage(html(BODY).encode(), "utf-8", True))
    assert "Абзац номер 7" in page.text
    assert "Магазин" not in page.text


@pytest.mark.parametrize(
    "head",
    [
        '<meta property="article:published_time" content="2026-11-19T10:00:00Z">',
        '<meta content="2026-11-19" itemprop="datePublished">',
        '<script type="application/ld+json">{"datePublished": "2026-11-19T10:00"}</script>',
    ],
)
def test_published_date(head: str) -> None:
    assert read_page(FetchedPage(html(BODY, head).encode(), None, True)).date == "2026-11-19"


def test_date_is_not_guessed():
    head = '<meta name="viewport" content="width=1"><meta name="year" content="2010-02-03">'
    page = FetchedPage(html(BODY + "<p>3 февраля 2010 года.</p>", head).encode(), None, True)
    assert read_page(page).date is None


def test_code_survives():
    code = "<pre><code>docker compose up -d\ndocker ps</code></pre>"
    text = read_page(FetchedPage(html(BODY + code + BODY).encode(), None, True)).text
    assert "docker compose up -d\ndocker ps" in text


def test_russian_encoding_from_meta():
    source = html(BODY, '<meta charset="windows-1251">').encode("cp1251")
    assert "научился новому" in read_page(FetchedPage(source, None, True)).text


def test_wrong_charset_in_header_does_not_break():
    assert "научился" in read_page(FetchedPage(html(BODY).encode(), "no-such", True)).text
    assert "научился" in read_page(FetchedPage(html(BODY).encode(), None, True)).text


def test_plain_text_is_taken_as_is():
    page = read_page(FetchedPage("строка <b>\x00 два".encode(), None, False))
    assert page.text == "строка <b> два"


def test_empty_and_broken_pages():
    assert read_page(FetchedPage(b"", None, True)).text == ""
    assert read_page(FetchedPage(b"<html><body></body></html>", None, True)).text == ""


def test_short_text_is_not_cut():
    assert pick("Коротко.", ["что угодно"], 6000) == "Коротко."


def test_long_text_keeps_beginning_and_matching_places():
    filler = [f"Посторонний абзац {n} про погоду и природу. " * 8 for n in range(60)]
    filler[40] = "Репликация PostgreSQL настраивается параметром wal_level. " * 6
    filler[20] = "Здесь про репликацию в двух словах. " * 8
    text = "\n".join(["Вступление статьи.", *filler])
    picked = pick(text, ["как настроить репликацию PostgreSQL"], 3000)
    assert picked.startswith("Вступление статьи.")
    assert picked.index("в двух словах") < picked.index("wal_level")
    assert len(picked) <= 3000


def test_one_endless_line_is_cut():
    assert 0 < len(pick("слово " * 5000, ["слово"], 1000)) <= 1000


@pytest.mark.parametrize("junk", ["<meta ", '<meta content="2026-01-01'])
def test_hostile_markup_does_not_hang(junk: str) -> None:
    # текст на странице нужен: без него до поиска даты не доходит
    text = "<p>Кофейня работает ежедневно с восьми утра до десяти вечера без перерыва.</p>" * 20
    source = f"<html><head>{junk * 10_000}</head><body><article>{text}</article></body></html>"
    started = time.monotonic()
    read_page(FetchedPage(source.encode(), None, True))
    assert time.monotonic() - started < 3
