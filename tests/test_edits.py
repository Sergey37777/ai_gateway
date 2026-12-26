"""Слияние правки строки со словами и сегментами (этап 8)."""

from dataclasses import replace

import pytest

from ai_gateway.backends.base import Segment, TranscriptionResult, Word
from ai_gateway.edits import SegmentRef, WordRange, apply_edit, merge_words, normalize_text
from tests.fakes import make_result


def words(*items: tuple[str, float, float]) -> list[Word]:
    return [Word(word=w, start=s, end=e) for w, s, e in items]


def segment(id_: int, start: float, end: float, text: str) -> Segment:
    return replace(make_result().segments[0], id=id_, start=start, end=end, text=text)


LINE = words(
    (" за", 1.0, 1.2), (" миграцию", 1.2, 2.0), (" отвечает", 2.0, 2.6), (" ляпин", 3.0, 3.4)
)


def result() -> TranscriptionResult:
    """Два сегмента; слово « ну» начинается чуть раньше своего сегмента, как бывает у Whisper."""
    return TranscriptionResult(
        text="привет всем ну что начнём",
        language="ru",
        duration=5.0,
        segments=[segment(0, 0.0, 2.0, " привет всем"), segment(1, 2.0, 5.0, " ну что начнём")],
        words=words(
            (" привет", 0.0, 1.0),
            (" всем", 1.0, 1.9),
            (" ну", 1.98, 2.4),
            (" что", 2.4, 3.0),
            (" начнём", 3.0, 4.0),
        ),
    )


def test_normalize_text():
    assert normalize_text("  а \n\n б\tв ") == "а б в"
    assert normalize_text(" \n ") == ""


def test_same_text_keeps_words():
    assert merge_words(LINE, "за миграцию отвечает ляпин") == LINE


def test_replace_one_word_keeps_other_times():
    merged = merge_words(LINE, "за миграцию отвечает Ляпин")
    assert merged[:3] == LINE[:3]
    assert merged[3] == Word(word=" Ляпин", start=3.0, end=3.4)


def test_replace_block_shares_interval_by_length():
    old = words((" гульнара", 0.0, 1.0), (" и", 1.0, 1.2), (" шнуратого", 1.2, 3.0))
    merged = merge_words(old, "Гульнара Ишмуратова")
    assert [w.word for w in merged] == [" Гульнара", " Ишмуратова"]
    assert merged[0].start == 0.0
    assert merged[1].end == 3.0
    assert merged[0].end == merged[1].start == pytest.approx(3.0 * 8 / 18, abs=0.001)


@pytest.mark.parametrize(
    ("text", "shared"),
    [
        ("вот за миграцию отвечает ляпин", (1.0, 1.2)),
        ("за нашу миграцию отвечает ляпин", (1.0, 1.2)),
        ("за миграцию отвечает ляпин сам", (3.0, 3.4)),
    ],
)
def test_insert_takes_time_from_neighbour_inside_line(text, shared):
    merged = merge_words(LINE, text)
    assert "".join(w.word for w in merged).strip() == text
    assert (merged[0].start, merged[-1].end) == (1.0, 3.4)
    assert all(a.end <= b.start for a, b in zip(merged, merged[1:], strict=False))
    # делится только один сосед, остальные слова нетронуты
    assert len([w for w in merged if shared[0] <= w.start and w.end <= shared[1]]) == 2
    assert len([w for w in LINE if w in merged]) == 3


def test_delete_word_and_line():
    assert merge_words(LINE, "за миграцию ляпин") == [LINE[0], LINE[1], LINE[3]]
    assert merge_words(LINE, "") == []


def test_repeated_words_keep_their_times():
    old = words((" да", 0.0, 0.3), (" да", 0.5, 0.8), (" да", 1.0, 1.3), (" конешно", 1.5, 2.0))
    assert merge_words(old, "да да да конечно")[:3] == old[:3]


def test_glued_parts_stay_when_untouched():
    # часть после дефиса Whisper отдаёт отдельным словом без пробела
    old = words((" пост", 0.0, 0.4), ("-гресс", 0.4, 0.9), (" база", 1.0, 1.5))
    assert merge_words(old, "пост-гресс База")[:2] == old[:2]
    fixed = merge_words(old, "Postgres база")
    assert fixed == [Word(word=" Postgres", start=0.0, end=0.9), old[2]]


def test_apply_edit_rebuilds_only_touched_segment():
    before = result()
    after = apply_edit(before, WordRange(2, 5), "ну что, начнём")
    assert after.segments[0] == before.segments[0]
    assert after.segments[1].text == " ну что, начнём"
    assert after.text == "привет всем ну что, начнём"
    assert after.words is not None and before.words is not None
    assert after.words[:3] == before.words[:3]
    assert after.words[4] == before.words[4]


def test_apply_edit_does_not_duplicate_word_on_segment_border():
    # « ну» по времени попадает в сегмент 0, но принадлежит сегменту 1
    after = apply_edit(result(), WordRange(0, 2), "Привет всем")
    assert after.text == "Привет всем ну что начнём"
    assert after.segments[0].text == " Привет всем"


def test_apply_edit_line_over_two_segments():
    after = apply_edit(result(), WordRange(1, 3), "всем коллегам ну")
    assert after.text == "привет всем коллегам ну что начнём"
    assert [s.id for s in after.segments] == [0, 1]
    assert after.words is not None
    assert after.words[1].start == 1.0


def test_apply_edit_empty_text_drops_segment():
    after = apply_edit(result(), WordRange(0, 2), "")
    assert [s.id for s in after.segments] == [1]
    assert after.text == "ну что начнём"
    cleared = apply_edit(after, WordRange(0, 3), "")
    assert (cleared.text, cleared.segments, cleared.words) == ("", [], [])


def test_apply_edit_first_and_last_words_stay_in_bounds():
    after = apply_edit(result(), WordRange(0, 5), "итак привет всем ну что начнём уже")
    assert after.words is not None
    assert (after.words[0].start, after.words[-1].end) == (0.0, 4.0)


def test_apply_edit_when_words_do_not_match_segments():
    # тексты разошлись — слова раскладываются по времени, текст не теряется
    odd = replace(
        result(), segments=[segment(0, 0.0, 2.0, " другое"), segment(1, 2.0, 5.0, " тут")]
    )
    after = apply_edit(odd, WordRange(3, 5), "что начали")
    assert after.segments[0].text == " другое"
    assert after.segments[1].text == " что начали"


def test_apply_edit_segment_without_words():
    before = replace(result(), words=None)
    after = apply_edit(before, SegmentRef(1), "Ну что, начнём")
    assert after.segments[1].text == " Ну что, начнём"
    assert after.text == "привет всем Ну что, начнём"
    assert after.words is None
    assert [s.id for s in apply_edit(before, SegmentRef(0), "").segments] == [1]


@pytest.mark.parametrize(
    "target", [WordRange(2, 2), WordRange(-1, 1), WordRange(0, 6), SegmentRef(0)]
)
def test_apply_edit_bad_target(target):
    with pytest.raises(ValueError):
        apply_edit(result(), target, "x")


@pytest.mark.parametrize("target", [WordRange(0, 1), SegmentRef(7)])
def test_apply_edit_bad_target_without_words(target):
    with pytest.raises(ValueError):
        apply_edit(replace(result(), words=None), target, "x")


def test_apply_edit_keeps_wordless_segment_inside_line():
    parts = result().segments
    quiet = segment(2, 1.95, 2.0, " угу")
    before = replace(
        result(), segments=[parts[0], quiet, parts[1]], text="привет всем угу ну что начнём"
    )
    after = apply_edit(before, WordRange(1, 3), "всем, ну")
    assert after.text == "привет всем, угу ну что начнём"
