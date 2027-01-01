"""Материал как текст, по частям: чистые функции (этап 15)."""

from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass

from ai_gateway.backends.base import TranscriptionResult
from ai_gateway.conversations import Message, UserMessage
from ai_gateway.diarization import Speakers
from ai_gateway.errors import GatewayError
from ai_gateway.search.chunks import transcript_lines

# знаков в одной части: около 5 тысяч токенов — читать можно и с окном 64k
PAGE = 15_000


@dataclass(frozen=True, slots=True)
class Page:
    text: str
    # `start` следующей части; None — материал закончился
    next: str | None


def beyond_end() -> GatewayError:
    return GatewayError(400, "invalid_start", "start указывает за конец материала", param="start")


def clock(seconds: float) -> str:
    """`12:34`, после часа — `1:02:03`."""
    minutes, second = divmod(int(seconds), 60)
    hours, minute = divmod(minutes, 60)
    return f"{hours}:{minute:02}:{second:02}" if hours else f"{minute:02}:{second:02}"


def transcription_page(
    result: TranscriptionResult, speakers: Speakers | None, start: float
) -> Page:
    """Реплики со временем, начиная с той, что звучит на секунде `start` или сразу после."""
    lines = list(transcript_lines(result, speakers))
    if start > 0 and (not lines or start >= max(line.end for line in lines)):
        raise beyond_end()
    first = bisect_left(lines, start, key=lambda line: line.start)
    # `start` предыдущей части совпадает с началом реплики точно, время от человека — попадает
    # внутрь реплики или в паузу
    exact = first < len(lines) and lines[first].start == start
    if not exact and first > 0 and lines[first - 1].end > start:
        first -= 1
    taken: list[str] = []
    size = 0
    for line in lines[first:]:
        text = f"[{clock(line.start)}] {line.text}"
        if taken and size + len(text) > PAGE:
            return Page("\n".join(taken), str(line.start))
        taken.append(text)
        size += len(text) + 1
    return Page("\n".join(taken), None)


def _units(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def document_page(text: str, start: int) -> Page:
    """Текст с места `start` в единицах UTF-16 — тех же, что в индексе поиска."""
    raw = text.encode("utf-16-le", "surrogatepass")
    if start and start * 2 >= len(raw):
        raise beyond_end()
    rest = raw[start * 2 :].decode("utf-16-le", "replace")
    if len(rest) <= PAGE:
        return Page(rest, None)
    # граница строки во второй половине части, иначе — как придётся
    line = rest.rfind("\n", PAGE // 2, PAGE) + 1
    part = rest[: line or PAGE]
    return Page(part, str(start + _units(part)))


def _header(number: int, message: Message) -> str:
    if isinstance(message, UserMessage):
        return f"### {number}. Пользователь"
    return f"### {number}. Модель {message.model or ''}".rstrip()


def _with_sources(message: Message) -> str:
    """Ответ по интернету ссылается на страницы номерами: без адресов они ничего не значат."""
    web = None if isinstance(message, UserMessage) else message.web
    sources = (web or {}).get("sources")
    lines = [
        f"[{number}] {' '.join(str(source.get('title', '')).split())} — {source.get('url', '')}"
        for number, source in enumerate(sources if isinstance(sources, list) else [], 1)
        if isinstance(source, dict)
    ]
    return "\n".join([message.text, "", "Источники:", *lines]) if lines else message.text


def conversation_page(messages: Sequence[Message], number: int, offset: int) -> Page:
    """Сообщения с номера `number` (с 1); `offset` — место внутри длинного сообщения."""
    if messages and not 1 <= number <= len(messages):
        raise beyond_end()
    taken: list[str] = []
    left = PAGE
    for index in range(number, len(messages) + 1):
        message = messages[index - 1]
        skip = offset if index == number else 0
        whole = _with_sources(message)
        if skip and skip >= len(whole):
            raise beyond_end()
        text = whole[skip:]
        if len(text) > left:
            # целиком не помещается: длинное режем, короткое оставляем следующей части
            if taken and len(text) <= PAGE:
                return Page("\n\n".join(taken), str(index))
            taken.append(f"{_header(index, message)}\n{text[:left]}")
            return Page("\n\n".join(taken), f"{index}+{skip + left}")
        taken.append(f"{_header(index, message)}\n{text}")
        left -= len(text)
        if left <= 0 and index < len(messages):
            return Page("\n\n".join(taken), str(index + 1))
    return Page("\n\n".join(taken), None)
