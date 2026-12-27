"""Деление записей, документов и диалогов на фрагменты для поиска (этап 11)."""

import json
import random
from pathlib import Path
from typing import Any

import pytest

from ai_gateway.backends.base import Segment, TranscriptionResult, Word
from ai_gateway.conversations import AssistantMessage, ImagePart, Message, UserMessage
from ai_gateway.diarization import LabeledTurn, Speakers
from ai_gateway.search.chunks import (
    GOAL,
    LIMIT,
    conversation_chunks,
    document_chunks,
    transcription_chunks,
)
from ai_gateway.search.utterances import utterances

EXAMPLES = json.loads(
    (Path(__file__).parents[1] / "web/src/transcribe/utterances.fixture.json").read_text(
        encoding="utf-8"
    )
)


def segment(i: int, text: str, start: float, end: float) -> Segment:
    return Segment(i, start, end, text, -0.1, 1.0, 0.0, 0.0)


def result(
    words: list[tuple[str, float, float]] | None = None,
    segments: list[tuple[str, float, float]] | None = None,
) -> TranscriptionResult:
    return TranscriptionResult(
        text="",
        language="ru",
        duration=0.0,
        segments=[segment(i, *s) for i, s in enumerate(segments or [])],
        words=[Word(*w) for w in words] if words else None,
    )


def speakers(*turns: tuple[float, float, str], names: dict[str, str] | None = None) -> Speakers:
    return Speakers("m", [LabeledTurn(*t) for t in turns], names or {})


def spoken(lines: list[tuple[str, str]]) -> tuple[TranscriptionResult, Speakers]:
    """Разговор: по слову в секунду, реплики подряд."""
    words, turns, now = [], [], 0.0
    for who, text in lines:
        start = now
        for word in text.split():
            words.append((f" {word}", now, now + 0.9))
            now += 1
        turns.append((start, now, who))
    return result(words), speakers(*turns, names={"S1": "Анна", "S2": "Пётр"})


def utf16(text: str, start: int, end: int) -> str:
    """`text.slice(start, end)` в JavaScript."""
    return text.encode("utf-16-le")[start * 2 : end * 2].decode("utf-16-le")


@pytest.mark.parametrize("example", EXAMPLES, ids=lambda e: e["name"])
def test_utterances_match_typescript(example: dict[str, Any]) -> None:
    found = utterances(
        result([tuple(w) for w in example["words"]], [tuple(s) for s in example["segments"]]),
        speakers(*[tuple(t) for t in example["turns"]]),
    )
    assert [[u.speaker, u.text, u.start, u.end] for u in found] == example["expected"]


def test_record_lines_have_names_and_time():
    chunks = transcription_chunks("Планёрка", *spoken([("S1", "когда запуск"), ("S2", "в марте")]))
    assert [c.text for c in chunks] == ["Анна: когда запуск\nПётр: в марте"]
    chunk = chunks[0]
    assert (chunk.start_at, chunk.end_at) == (0.0, 3.9)
    assert (chunk.speakers, chunk.caption) == (("Анна", "Пётр"), "Планёрка")
    assert (chunk.char_start, chunk.char_end, chunk.message) == (None, None, None)


def test_unnamed_speaker():
    found = transcription_chunks("", result([(" да", 0, 1)]), speakers((0, 1, "S3")))
    assert (found[0].text, found[0].speakers) == ("Спикер 3: да", ("Спикер 3",))


def test_record_without_speakers_and_words():
    source = result(segments=[(" Раз.", 0, 1), (" Два.", 1.2, 2), (" Три.", 9, 10)])
    found = transcription_chunks("Заметка", source, None)
    assert [(c.text, c.start_at, c.end_at, c.speakers) for c in found] == [
        ("Раз. Два.\nТри.", 0, 10, ())
    ]


def test_short_last_line_is_repeated():
    """Вопрос в конце фрагмента повторяется перед ответом — их не разрывает граница."""
    lines = [("S1", "слово " * 100), ("S2", "а когда запуск"), ("S1", "ответ " * 160)]
    chunks = transcription_chunks("", *spoken(lines))
    assert len(chunks) == 2
    assert chunks[0].text.endswith("Пётр: а когда запуск")
    assert chunks[1].text.startswith("Пётр: а когда запуск\nАнна: ответ")
    assert chunks[1].start_at == 100.0


def test_short_line_alone_joins_the_next():
    chunks = transcription_chunks("", *spoken([("S1", "а когда запуск"), ("S2", "ответ " * 165)]))
    assert len(chunks) == 1


def test_long_monologue_is_split_with_time():
    text = " ".join(f"Предложение номер {i} о сроках." for i in range(200))
    chunks = transcription_chunks("", *spoken([("S1", text)]))
    assert len(chunks) > 5
    assert all(c.text.startswith("Анна: Предложение") for c in chunks)
    assert all(c.text.endswith("сроках.") for c in chunks)
    # 5 слов по секунде на предложение: время фрагмента — от его первого слова
    first = int(chunks[1].text.split()[3])
    assert chunks[1].start_at == first * 5


def test_document_sections_with_heading_path():
    text = "# План\n\nВступление.\n\n## Сроки\n\nЗапуск в марте.\n\n## Бюджет\n\nДва миллиона.\n"
    chunks = document_chunks("План релиза", "markdown", text)
    assert [c.text for c in chunks] == [
        "# План\n\nВступление.",
        "## Сроки\n\nЗапуск в марте.",
        "## Бюджет\n\nДва миллиона.",
    ]
    assert [c.caption for c in chunks] == [
        "План релиза › План",
        "План релиза › План › Сроки",
        "План релиза › План › Бюджет",
    ]


def test_heading_without_text_joins_the_next_section():
    chunks = document_chunks("Д", "markdown", "# План\n\n## Сроки\n\nМарт.")
    assert [(c.text, c.caption) for c in chunks] == [
        ("# План\n\n## Сроки\n\nМарт.", "Д › План › Сроки")
    ]


def test_plain_text_has_no_headings():
    chunks = document_chunks("Д", "text", "# не заголовок\n\nтекст")
    assert [(c.text, c.caption) for c in chunks] == [("# не заголовок\n\nтекст", "Д")]


def test_offsets_are_javascript_ones():
    text = "Привет 😀😀\n\n# 😀 Сроки\n\nМарт 😀."
    chunks = document_chunks("Д", "markdown", text)
    assert [utf16(text, c.char_start or 0, c.char_end or 0) for c in chunks] == [
        c.text for c in chunks
    ]
    assert chunks[1].char_start == len("Привет xxxx\n\n")


def test_code_block_is_not_cut():
    code = "```python\n" + "\n\n".join(f"x{i} = {i}  # комментарий" for i in range(50)) + "\n```"
    assert GOAL < len(code) < LIMIT
    text = f"{'Введение. ' * 50}\n\n{code}\n\n# в коде заголовков нет\n\nКонец."
    chunks = document_chunks("Д", "markdown", text)
    assert code in [c.text for c in chunks]


def test_hash_inside_code_is_not_a_heading():
    chunks = document_chunks("Д", "markdown", "```sh\n# комментарий\nls\n```\n\nтекст")
    assert [c.caption for c in chunks] == ["Д"]


def test_long_code_is_split_by_lines():
    code = "```\n" + "\n".join(f"строка {i} кода" for i in range(300)) + "\n```"
    chunks = document_chunks("Д", "markdown", code)
    assert all(c.text.startswith(("строка", "```")) for c in chunks)
    assert all(c.text.endswith(("кода", "```")) for c in chunks)


def test_dialog_message_is_a_chunk():
    messages: list[Message] = [
        UserMessage("Когда запуск?", (ImagePart("схема.png", "data:image/png;base64,AAAA"),)),
        AssistantMessage("В марте.", "СЕКРЕТНЫЕ РАССУЖДЕНИЯ", "done", None, None, "m"),
        AssistantMessage("  ", "", "stopped", None, None, "m"),
    ]
    chunks = conversation_chunks("Релиз", messages)
    assert [(c.text, c.caption, c.message) for c in chunks] == [
        ("Когда запуск?", "Релиз", 0),
        ("В марте.", "Релиз › Когда запуск?", 1),
    ]


def test_long_answer_is_split_by_paragraphs():
    answer = "\n\n".join(f"Абзац {i}. " + "текст " * 60 for i in range(10))
    question = "Вопрос " * 100
    chunks = conversation_chunks(
        "Релиз",
        [UserMessage(question, ()), AssistantMessage(answer, "", "done", None, None, "m")],
    )
    parts = [c for c in chunks if c.message == 1]
    assert len(parts) > 3
    assert all(c.text.startswith("Абзац") for c in parts)
    assert parts[0].caption == "Релиз › " + question[:200].strip()


def test_caption_is_bounded():
    """Подпись не должна съесть окно модели (2048 токенов)."""
    text = "# " + "Очень длинный заголовок " * 40 + "\n\nтекст"
    assert max(len(c.caption) for c in document_chunks("Д" * 200, "markdown", text)) <= 300


def test_empty_sources():
    assert transcription_chunks("Т", result(), None) == []
    assert transcription_chunks("Т", result(segments=[("  ", 0, 1)]), None) == []
    assert document_chunks("Д", "markdown", " \n\n ") == []
    assert conversation_chunks("Б", []) == []


def _squeezed(text: str) -> str:
    return "".join(text.split())


@pytest.mark.parametrize("seed", range(12))
def test_document_is_covered_and_bounded(seed):
    """Любой документ покрыт целиком и по порядку, фрагменты не длиннее предела."""
    rnd = random.Random(seed)
    alphabet = [
        "слово",
        "😀",
        "Конец.",
        "a" * 40,
        "\n",
        "\n\n",
        "\n# Раздел\n",
        "\n```\n",
        "| а | б |\n",
    ]
    text = " ".join(rnd.choice(alphabet) for _ in range(rnd.randint(1, 1500)))
    text += "б" * rnd.choice([0, 5000])
    chunks = document_chunks("Д", rnd.choice(["markdown", "text"]), text)
    assert _squeezed("".join(c.text for c in chunks)) == _squeezed(text)
    assert all(0 < len(c.text) <= LIMIT for c in chunks)
    assert all(c.text == utf16(text, c.char_start or 0, c.char_end or 0) for c in chunks)


@pytest.mark.parametrize("seed", range(8))
def test_record_is_covered_and_bounded(seed):
    rnd = random.Random(seed)
    lines = [
        (rnd.choice(["S1", "S2"]), " ".join(f"с{n}ло." for n in range(rnd.randint(1, 500))))
        for _ in range(12)
    ]
    source, who = spoken(lines)
    chunks = transcription_chunks("", source, who)
    assert all(0 < len(c.text) <= LIMIT for c in chunks)
    starts = [c.start_at or 0 for c in chunks]
    ends = [c.end_at or 0 for c in chunks]
    assert starts == sorted(starts) and ends == sorted(ends)
    assert (starts[0], ends[-1]) == (0, (source.words or [])[-1].end)
    # каждое слово записи попало во фрагмент, который его и содержит
    for word in source.words or []:
        assert any(
            word.word.strip() in c.text
            for c, start, end in zip(chunks, starts, ends, strict=True)
            if start <= word.start and word.end <= end
        )
