"""Объединение поиска по смыслу и по словам (этап 11)."""

import pytest

from ai_gateway.search.ranking import cap_per_source, fuse, word_weight

A, B, C, D = (1, 0), (2, 0), (3, 0), (4, 0)


def order(
    meaning: list[tuple[int, int]], words: list[tuple[int, int]], weight: float
) -> list[tuple[int, int]]:
    return [key for key, _ in fuse(meaning, words, weight)]


def test_found_both_ways_is_higher():
    assert order([A, B], [C, B], 1) == [B, A, C]


def test_question_trusts_meaning_and_term_trusts_words():
    assert order([A, B], [C, D], word_weight("когда мы запускаемся"))[:2] == [A, B]
    assert order([A, B], [C, D], word_weight("Иванов"))[:2] == [C, D]


@pytest.mark.parametrize(
    ("query", "weight"),
    [("Иванов", 2), (" сроки  запуска ", 2), ("сроки запуска проекта", 0.1)],
)
def test_word_weight_by_query_length(query, weight):
    assert word_weight(query) == weight


def test_scores_fall():
    scores = [score for _, score in fuse([A, B, C], [C], 0.1)]
    assert scores == sorted(scores, reverse=True)
    # C третий по смыслу, но единственный найден и по словам
    assert scores[0] == pytest.approx(1 / 63 + 0.1 / 61)


def test_one_source_does_not_push_out_others():
    long_record = [(1, position) for position in range(9)]
    ranked = [(key, 1.0) for key in [*long_record, B]]
    assert [key for key, _ in cap_per_source(ranked, 5)] == [*long_record[:5], B]
