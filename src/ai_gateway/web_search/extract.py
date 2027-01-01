"""Основной текст страницы и куски, которые относятся к запросу (этап 19)."""

import codecs
import re
from dataclasses import dataclass

import trafilatura

from ai_gateway.web_search.fetch import FetchedPage

CHUNK = 800
GAP = "\n…\n"
_META_CHARSET = re.compile(rb"<meta[^>]+charset\s*=\s*[\"']?\s*([\w-]+)", re.IGNORECASE)
# только явная дата публикации: угаданная по тексту бывает на годы мимо, а модель ей верит
_PUBLISHED = (
    re.compile(
        r"<meta[^>]{1,300}(?:article:published_time|datePublished)[\"'][^>]{0,300}?"
        r"content\s*=\s*[\"']\s*((?:19|20)\d\d-\d\d-\d\d)",
        re.IGNORECASE,
    ),
    re.compile(
        r"<meta[^>]{1,300}content\s*=\s*[\"']\s*((?:19|20)\d\d-\d\d-\d\d)[^>]{0,300}?"
        r"(?:article:published_time|datePublished)",
        re.IGNORECASE,
    ),
    re.compile(r"\"datePublished\"\s*:\s*\"((?:19|20)\d\d-\d\d-\d\d)"),
)
# дальше начала страницы дату не ищем, и длина шага ограничена: иначе чужая разметка подвесит разбор
HEAD_CHARS = 200_000
_WORD = re.compile(r"\w+")
_SENTENCE = re.compile(r"(?<=[.!?…])\s+")


@dataclass(frozen=True, slots=True)
class PageText:
    text: str
    # дата публикации, ГГГГ-ММ-ДД
    date: str | None


def _known(charset: str | None) -> str | None:
    try:
        return None if charset is None else codecs.lookup(charset).name
    except LookupError:
        return None


def decode(body: bytes, charset: str | None) -> str:
    """Кодировка — из заголовка, из `<meta>`, иначе UTF-8, а если не он — windows-1251."""
    meta = _META_CHARSET.search(body[:4096])
    for name in (_known(charset), _known(meta[1].decode("ascii")) if meta else None):
        if name is not None:
            return body.decode(name, "replace")
    try:
        return body.decode("utf-8")
    except UnicodeDecodeError:
        return body.decode("cp1251", "replace")


def _published(source: str) -> str | None:
    found = (pattern.search(source, 0, HEAD_CHARS) for pattern in _PUBLISHED)
    return next((match[1] for match in found if match is not None), None)


def read_page(page: FetchedPage) -> PageText:
    """Текст без меню и рекламы; пустой, если его нет. Вызывать в потоке: разбор — до секунд."""
    source = decode(page.body, page.charset).replace("\x00", "")
    if not page.html:
        return PageText(source.strip(), None)
    try:
        found = trafilatura.bare_extraction(
            source,
            include_comments=False,
            include_formatting=True,
        )
    except Exception:
        # чужая разметка бывает любой: неразобранная страница — просто страница без текста
        return PageText("", None)
    if found is None or isinstance(found, dict):
        return PageText("", None)
    return PageText((found.text or "").strip(), _published(source))


def _stems(text: str) -> set[str]:
    """Слова без окончаний: «репликацию» и «репликация» — одно."""
    words = (word.lower() for word in _WORD.findall(text))
    return {word[:-2] if len(word) > 5 else word for word in words if len(word) > 2}


def _split(paragraph: str) -> list[str]:
    if len(paragraph) <= CHUNK:
        return [paragraph]
    parts: list[str] = []
    for sentence in _SENTENCE.split(paragraph):
        if parts and len(parts[-1]) + len(sentence) < CHUNK:
            parts[-1] += f" {sentence}"
        else:
            parts += [sentence[i : i + CHUNK] for i in range(0, len(sentence), CHUNK)]
    return parts


def _chunks(text: str) -> list[str]:
    chunks: list[str] = []
    for paragraph in text.splitlines():
        for part in _split(paragraph):
            if chunks and len(chunks[-1]) + len(part) < CHUNK:
                chunks[-1] += f"\n{part}"
            else:
                chunks.append(part)
    return chunks


def pick(text: str, queries: list[str], limit: int) -> str:
    """Начало текста и куски, где больше слов запроса, — по порядку и не длиннее `limit`."""
    if len(text) <= limit:
        return text
    wanted = _stems(" ".join(queries))
    chunks = _chunks(text)
    scores = [len(wanted & _stems(chunk)) for chunk in chunks]
    # сначала первый кусок, затем лучшие; при равенстве — тот, что раньше
    order = [0, *sorted(range(1, len(chunks)), key=lambda i: (-scores[i], i))]
    taken: list[int] = []
    left = limit
    for index in order:
        size = len(chunks[index]) + len(GAP)
        if size <= left:
            taken.append(index)
            left -= size
    taken.sort()
    result = ""
    for place, index in enumerate(taken):
        if place > 0:
            result += "\n" if taken[place - 1] == index - 1 else GAP
        result += chunks[index]
    return result.strip()
