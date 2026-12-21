import pytest

from diar.rttm import Segment, format_rttm, merge_adjacent, parse_rttm, read_rttm, write_rttm


def test_roundtrip(tmp_path):
    segs = [Segment(1.5, 3.25, "B"), Segment(0.0, 1.0, "A")]
    path = tmp_path / "x" / "a.rttm"
    write_rttm(path, "rec1", segs)
    assert read_rttm(path) == {"rec1": [Segment(0.0, 1.0, "A"), Segment(1.5, 3.25, "B")]}


def test_format_skips_empty_and_rounds():
    text = format_rttm("u", [Segment(0.0, 0.0, "A"), Segment(0.1234, 1.0, "A")])
    assert text == "SPEAKER u 1 0.123 0.877 <NA> <NA> A <NA> <NA>\n"


def test_parse_ignores_other_lines_and_groups_by_uri():
    text = (
        "SPKR-INFO u 1 <NA> <NA> <NA> unknown A <NA> <NA>\n"
        "SPEAKER u 1 0.5 1.0 <NA> <NA> A <NA> <NA>\n"
        "\n"
        "SPEAKER v 1 2 1 <NA> <NA> spk_1 <NA> <NA>\n"
    )
    assert parse_rttm(text) == {"u": [Segment(0.5, 1.5, "A")], "v": [Segment(2.0, 3.0, "spk_1")]}


def test_parse_rejects_short_line():
    with pytest.raises(ValueError, match="строка 1"):
        parse_rttm("SPEAKER u 1 0.5\n")


def test_merge_same_speaker_within_gap():
    segs = [Segment(0, 1, "A"), Segment(1.2, 2, "A"), Segment(3, 4, "A")]
    assert merge_adjacent(segs, max_gap=0.3) == [Segment(0, 2, "A"), Segment(3, 4, "A")]


def test_merge_blocked_by_other_speaker():
    segs = [Segment(0, 1, "A"), Segment(1.0, 1.1, "B"), Segment(1.1, 2, "A")]
    assert merge_adjacent(segs, max_gap=0.5) == segs


def test_merge_overlapping_same_speaker():
    assert merge_adjacent([Segment(0, 2, "A"), Segment(1, 1.5, "A")]) == [Segment(0, 2, "A")]
