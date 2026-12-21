"""Раскладка синтетического диалога из реплик разных дикторов (без звука — только время).

Диалог собирается по очереди «ходами»: ход — 1–3 подряд идущих фрагмента одного диктора,
следующий ход — другой диктор. Между ходами пауза или (с заданной вероятностью) наложение.
Наложение не длиннее половины предыдущего хода и половины первого фрагмента нового хода —
поэтому одновременно говорят не больше двух дикторов.
"""

from __future__ import annotations

import random
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from diar.rttm import Segment, merge_adjacent


@dataclass(frozen=True, slots=True)
class Clip:
    """Фрагмент речи диктора; `key` — по нему потом берётся звук."""

    speaker: str
    key: str
    duration: float


@dataclass(frozen=True, slots=True)
class Placement:
    clip: Clip
    start: float
    turn: int

    @property
    def end(self) -> float:
        return self.start + self.clip.duration


@dataclass(frozen=True, slots=True)
class DialogParams:
    target_duration: float = 480.0
    pause: tuple[float, float] = (0.1, 1.0)
    overlap_prob: float = 0.15
    overlap: tuple[float, float] = (0.3, 1.5)
    clips_per_turn: tuple[int, int] = (1, 3)
    # пауза между фрагментами внутри хода (один диктор продолжает говорить)
    inner_gap: float = 0.15


def plan_dialog(
    pools: Mapping[str, Sequence[Clip]], params: DialogParams, rng: random.Random
) -> list[Placement]:
    """Раскладывает фрагменты из `pools` (диктор → фрагменты по порядку) во времени.

    Фрагменты каждого диктора берутся по порядку, без повторов. Диалог заканчивается, когда
    достигнута `target_duration` или у дикторов кончились фрагменты.
    """
    if len(pools) < 2:
        raise ValueError("нужно минимум два диктора")
    cursors = dict.fromkeys(pools, 0)
    spoken: set[str] = set()
    placements: list[Placement] = []
    prev_speaker: str | None = None
    prev_turn_start = 0.0
    prev_turn_end = 0.0
    turn = 0
    while prev_turn_end < params.target_duration:
        candidates = [s for s in pools if s != prev_speaker and cursors[s] < len(pools[s])]
        if not candidates:
            break
        # сначала каждый диктор должен хотя бы раз заговорить
        unheard = [s for s in candidates if s not in spoken]
        if unheard:
            candidates = unheard
        speaker = rng.choice(sorted(candidates))
        count = rng.randint(*params.clips_per_turn)
        clips = list(pools[speaker][cursors[speaker] : cursors[speaker] + count])
        cursors[speaker] += len(clips)

        if turn == 0:
            start = 0.0
        elif rng.random() < params.overlap_prob:
            limit = min(
                params.overlap[1],
                (prev_turn_end - prev_turn_start) / 2,
                clips[0].duration / 2,
            )
            overlap = rng.uniform(params.overlap[0], limit) if limit > params.overlap[0] else 0.0
            start = prev_turn_end - overlap
        else:
            start = prev_turn_end + rng.uniform(*params.pause)

        turn_start = start
        for i, clip in enumerate(clips):
            if i > 0:
                start += params.inner_gap
            placements.append(Placement(clip, start, turn))
            start += clip.duration
        spoken.add(speaker)
        prev_speaker, prev_turn_start, prev_turn_end = speaker, turn_start, start
        turn += 1
    return placements


def reference(placements: Sequence[Placement], merge_gap: float = 0.3) -> list[Segment]:
    """Эталонная разметка: фрагменты одного хода склеиваются в один сегмент."""
    segments = [Segment(p.start, p.end, p.clip.speaker) for p in placements]
    return merge_adjacent(segments, max_gap=merge_gap)


def max_concurrent(segments: Sequence[Segment]) -> int:
    """Наибольшее число одновременно звучащих сегментов (для проверок)."""
    events = sorted(
        [(s.start, 1) for s in segments] + [(s.end, -1) for s in segments],
        key=lambda e: (e[0], e[1]),
    )
    current = best = 0
    for _, delta in events:
        current += delta
        best = max(best, current)
    return best
