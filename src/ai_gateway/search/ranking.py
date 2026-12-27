"""Объединение находок по смыслу и по словам: чистые функции (этап 11)."""

from collections.abc import Sequence

# фрагмент: (источник, позиция в нём)
ChunkKey = tuple[int, int]

# сглаживание reciprocal rank fusion: место в списке важнее, чем точная оценка
RRF_K = 60
# Веса слов — замер на архиве. Поровну со смыслом они портят ответы на вопросы (recall@10
# 97,6 → 84,3 %), а без них не находятся имена и коды (28,7 % вместо 93,8 %).
TERM_WORDS = 2
TERM_WEIGHT = 2.0
QUESTION_WEIGHT = 0.1


def is_term(query: str) -> bool:
    """Имя, термин, код — не больше двух слов; длиннее — вопрос."""
    return len(query.split()) <= TERM_WORDS


def word_weight(query: str) -> float:
    return TERM_WEIGHT if is_term(query) else QUESTION_WEIGHT


def fuse(
    meaning: Sequence[ChunkKey], words: Sequence[ChunkKey], weight: float
) -> list[tuple[ChunkKey, float]]:
    """Reciprocal rank fusion: оценки двух поисков несравнимы, места в списках — сравнимы."""
    scores: dict[ChunkKey, float] = {}
    for keys, factor in ((meaning, 1.0), (words, weight)):
        for rank, key in enumerate(keys, start=1):
            scores[key] = scores.get(key, 0.0) + factor / (RRF_K + rank)
    return sorted(scores.items(), key=lambda item: -item[1])


def cap_per_source(
    ranked: Sequence[tuple[ChunkKey, float]], limit: int
) -> list[tuple[ChunkKey, float]]:
    """Не больше `limit` фрагментов источника: длинная запись не вытесняет остальные."""
    taken: dict[int, int] = {}
    result = []
    for key, score in ranked:
        taken[key[0]] = taken.get(key[0], 0) + 1
        if taken[key[0]] <= limit:
            result.append((key, score))
    return result
