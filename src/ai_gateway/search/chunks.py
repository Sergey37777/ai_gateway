"""Деление источников на фрагменты для поиска: чистые функции без БД и моделей (этап 11)."""

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass

from ai_gateway.backends.base import TranscriptionResult
from ai_gateway.conversations import Message, UserMessage
from ai_gateway.diarization import Speakers, speaker_name
from ai_gateway.documents import DocumentFormat
from ai_gateway.search.utterances import Utterance, utterances

# знаков во фрагменте: к чему стремимся и сколько нельзя превышать
GOAL = 1000
LIMIT = 1500
# короче — кусок не остаётся один, а последняя реплика повторяется в следующем фрагменте
SHORT = 300
# подпись идёт в модель вместе с текстом, а её окно невелико
MAX_CAPTION = 300
MAX_QUESTION = 200

_SENTENCE = re.compile(r"[.!?…][»\")\]]*\s+|\n+")
_VISIBLE = re.compile(r"\S")
_LINE = re.compile(r"\n+")
_HEADING = re.compile(r" {0,3}(#{1,6})[ \t]+(.+)")
_FENCE = re.compile(r" {0,3}(`{3,}|~{3,})")


@dataclass(frozen=True, slots=True)
class Chunk:
    text: str
    # откуда фрагмент: название, путь заголовков, вопрос; видит только модель поиска
    caption: str
    # секунды записи
    start_at: float | None = None
    end_at: float | None = None
    # место в документе — в единицах UTF-16, как в JavaScript
    char_start: int | None = None
    char_end: int | None = None
    # позиция сообщения в диалоге
    message: int | None = None
    speakers: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class _Block:
    start: int
    end: int
    # фрагмент не переходит из одной группы (раздела) в другую
    group: int
    # блоки кода и таблицы режутся только по строкам
    by_lines: bool = False


def _caption(*parts: str) -> str:
    return " › ".join(" ".join(p.split()) for p in parts if p.strip())[:MAX_CAPTION].strip()


def _trim(text: str, start: int, end: int) -> tuple[int, int]:
    piece = text[start:end]
    return start + len(piece) - len(piece.lstrip()), end - len(piece) + len(piece.rstrip())


def _split(
    text: str, start: int, end: int, boundary: re.Pattern[str], limit: int = LIMIT
) -> Iterator[tuple[int, int]]:
    """Режет `text[start:end]` на куски не длиннее `limit`: по границе, пробелу, как придётся."""
    goal = min(GOAL, limit)
    start, end = _trim(text, start, end)
    while end - start > limit:
        cuts = [m.end() for m in boundary.finditer(text, start, start + limit)]
        near = [c for c in cuts if c <= start + goal]
        space = text.rfind(" ", start + 1, start + limit) + 1
        cut = near[-1] if near else cuts[0] if cuts else space or start + limit
        yield _trim(text, start, cut)
        # не `_trim`: копировать весь остаток на каждом шаге — квадратично
        rest = _VISIBLE.search(text, cut, end)
        start = end if rest is None else rest.start()
    if start < end:
        yield start, end


def _closes(size: int, following: int) -> bool:
    """Пора ли закончить фрагмент длиной `size` перед куском длиной `following`."""
    total = size + following
    return total > GOAL and (size >= SHORT or total > LIMIT)


# --- записи --------------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Line:
    text: str
    start: float
    end: float
    speaker: str | None


def _lines(utterance: Utterance, names: dict[str, str]) -> Iterator[_Line]:
    speaker = None if utterance.speaker is None else speaker_name(utterance.speaker, names)
    prefix = "" if speaker is None else f"{speaker}: "
    pieces = _split(utterance.text, 0, len(utterance.text), _SENTENCE, LIMIT - len(prefix))
    index = 0
    spans = utterance.spans
    for start, end in pieces:
        while index < len(spans) - 1 and spans[index].char_end <= start:
            index += 1
        inside = [spans[index]]
        while index < len(spans) - 1 and spans[index + 1].char_start < end:
            index += 1
            inside.append(spans[index])
        yield _Line(
            prefix + utterance.text[start:end],
            inside[0].start,
            max(s.end for s in inside),
            speaker,
        )


def transcript_lines(result: TranscriptionResult, speakers: Speakers | None) -> Iterator[_Line]:
    """Реплики по порядку, длинные — кусками; имя спикера — в начале текста."""
    names = speakers.names if speakers is not None else {}
    for utterance in utterances(result, speakers):
        yield from _lines(utterance, names)


def transcription_chunks(
    title: str, result: TranscriptionResult, speakers: Speakers | None
) -> list[Chunk]:
    """Реплики подряд; короткая последняя повторяется в начале следующего фрагмента."""
    chunks: list[Chunk] = []
    current: list[_Line] = []

    def close() -> None:
        chunks.append(
            Chunk(
                text="\n".join(line.text for line in current),
                caption=_caption(title),
                start_at=current[0].start,
                end_at=max(line.end for line in current),
                speakers=tuple(dict.fromkeys(x.speaker for x in current if x.speaker)),
            )
        )

    for line in transcript_lines(result, speakers):
        following = len(line.text) + 1
        if current and _closes(len("\n".join(x.text for x in current)), following):
            close()
            last = len(current[-1].text)
            repeat = len(current) > 1 and last < SHORT and last + following <= LIMIT
            current = current[-1:] if repeat else []
        current.append(line)
    if current:
        close()
    return chunks


# --- документы и сообщения -----------------------------------------------------------------


def _blocks(
    text: str, *, markdown: bool, headings: bool
) -> tuple[list[_Block], list[tuple[str, ...]]]:
    """Абзацы, блоки кода и таблицы; второй список — путь заголовков каждой группы."""
    blocks: list[_Block] = []
    paths: list[tuple[str, ...]] = [()]
    path: list[tuple[int, str]] = []
    opened: int | None = None  # начало текущего блока
    by_lines = False
    fence: str | None = None
    # в группе пока только заголовки: следующий продолжит её, а не начнёт новую
    bare = True
    position = 0

    def flush(end: int) -> None:
        nonlocal opened, bare
        if opened is not None:
            blocks.append(_Block(opened, end, len(paths) - 1, by_lines))
            opened, bare = None, False

    for line in text.splitlines(keepends=True):
        start, position = position, position + len(line)
        mark = _FENCE.match(line) if markdown else None
        if fence is not None:
            if mark and mark[1].startswith(fence) and not line[mark.end() :].strip():
                fence = None
                flush(position)
            continue
        if mark:
            flush(start)
            opened, by_lines, fence = start, True, mark[1]
            continue
        heading = _HEADING.match(line) if headings else None
        if heading:
            flush(start)
            level = len(heading[1])
            path = [*((lvl, name) for lvl, name in path if lvl < level), (level, heading[2])]
            names = tuple(name.rstrip("# \t\r\n") for _, name in path)
            if bare:
                paths[-1] = names
            else:
                paths.append(names)
            blocks.append(_Block(start, position, len(paths) - 1))
            bare = True
        elif not line.strip():
            flush(start)
        elif opened is None:
            opened, by_lines = start, markdown and line.lstrip().startswith("|")
    flush(len(text))
    return blocks, paths


def _pack(text: str, blocks: Sequence[_Block]) -> list[tuple[int, int, int]]:
    """Соседние блоки одной группы — вместе: `(начало, конец, группа)`."""
    packed: list[tuple[int, int, int]] = []
    for block in blocks:
        boundary = _LINE if block.by_lines else _SENTENCE
        for start, end in _split(text, block.start, block.end, boundary):
            if packed:
                first, last, group = packed[-1]
                if group == block.group and not _closes(last - first, end - last):
                    packed[-1] = (first, end, group)
                    continue
            packed.append((start, end, block.group))
    return packed


def document_chunks(title: str, format: DocumentFormat, text: str) -> list[Chunk]:
    """Документ по заголовкам, внутри раздела — по абзацам."""
    markdown = format == "markdown"
    blocks, paths = _blocks(text, markdown=markdown, headings=markdown)
    chunks: list[Chunk] = []
    # смещения UTF-16 считаются на ходу: пересчёт с начала документа был бы квадратичным
    position = units = 0

    def offset(at: int) -> int:
        nonlocal position, units
        units += len(text[position:at].encode("utf-16-le", "surrogatepass")) // 2
        position = at
        return units

    for start, end, group in _pack(text, blocks):
        chunks.append(
            Chunk(
                text=text[start:end],
                caption=_caption(title, *paths[group]),
                char_start=offset(start),
                char_end=offset(end),
            )
        )
    return chunks


def conversation_chunks(title: str, messages: Sequence[Message]) -> list[Chunk]:
    """Сообщение — фрагмент, длинное делится по абзацам; рассуждения и картинки не ищутся."""
    chunks: list[Chunk] = []
    question = ""
    for index, message in enumerate(messages):
        if isinstance(message, UserMessage):
            question = " ".join(message.text.split())[:MAX_QUESTION].strip()
            caption = _caption(title)
        else:
            caption = _caption(title, question)
        blocks, _ = _blocks(message.text, markdown=True, headings=False)
        chunks += [
            Chunk(text=message.text[start:end], caption=caption, message=index)
            for start, end, _ in _pack(message.text, blocks)
        ]
    return chunks
