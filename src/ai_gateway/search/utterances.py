"""Реплики записи: слова Whisper + разметка спикеров.

Повторяет `web/src/transcribe/speakers.ts`; одинаковое поведение закрепляют общие примеры
`web/src/transcribe/utterances.fixture.json` — их проверяют и pytest, и Vitest.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

from ai_gateway.backends.base import Segment, TranscriptionResult, Word
from ai_gateway.diarization import LabeledTurn, Speakers

# пауза, после которой у того же спикера начинается новая реплика (секунды)
UTTERANCE_PAUSE = 2.0
# насколько далеко от слова ещё ищется реплика разметки (секунды)
NEAR = 1.0


@dataclass(frozen=True, slots=True)
class TimedSpan:
    """Кусок текста реплики (слово или сегмент) и его время."""

    char_start: int
    char_end: int
    start: float
    end: float


@dataclass(frozen=True, slots=True)
class Utterance:
    # None — у записи нет разметки
    speaker: str | None
    text: str
    start: float
    end: float
    spans: tuple[TimedSpan, ...]


def assign_speakers(
    items: Sequence[Word | Segment], turns: Sequence[LabeledTurn]
) -> list[str | None]:
    """Спикер каждого слова: наибольшее пересечение, иначе ближайшая реплика, иначе прежний."""
    ordered = sorted(turns, key=lambda t: (t.start, t.end))
    result: list[str | None] = []
    first = 0
    previous: str | None = None
    for item in items:
        while first < len(ordered) and ordered[first].end < item.start - NEAR:
            first += 1
        best: str | None = None
        best_overlap = 0.0
        nearest: str | None = None
        nearest_gap = math.inf
        # на шаг назад: длинная реплика могла закончиться позже следующей за ней короткой
        for index in range(max(0, first - 1), len(ordered)):
            turn = ordered[index]
            if turn.start > item.end + NEAR:
                break
            overlap = min(turn.end, item.end) - max(turn.start, item.start)
            if overlap > best_overlap:
                best_overlap, best = overlap, turn.speaker
            gap = max(turn.start - item.end, item.start - turn.end, 0.0)
            if gap < nearest_gap:
                nearest_gap, nearest = gap, turn.speaker
        speaker = best or (nearest if nearest_gap <= NEAR else previous)
        result.append(speaker)
        previous = speaker or previous
    return result


def _utterance(speaker: str | None, items: Sequence[Word | Segment]) -> Utterance:
    text = ""
    spans: list[TimedSpan] = []
    for item in items:
        # у слов пробел — часть слова, сегменты соединяются пробелом
        part = item.word if isinstance(item, Word) else " " + item.text.strip()
        if not text:
            part = part.lstrip()
        if not part.strip():
            continue
        lead = len(part) - len(part.lstrip())
        spans.append(TimedSpan(len(text) + lead, len(text + part), item.start, item.end))
        text += part
    end = max(item.end for item in items)
    return Utterance(speaker, text.rstrip(), items[0].start, end, tuple(spans))


def utterances(result: TranscriptionResult, speakers: Speakers | None) -> list[Utterance]:
    """Реплики по порядку; без разметки текст делится только паузами."""
    items: Sequence[Word | Segment] = result.words or result.segments
    labels: list[str | None] = [None] * len(items)
    if speakers is not None:
        labels = assign_speakers(items, speakers.turns)
    groups: list[tuple[str | None, list[Word | Segment]]] = []
    end = 0.0
    for item, label in zip(items, labels, strict=True):
        speaker = label
        if speakers is not None and speaker is None:
            speaker = groups[-1][0] if groups else "S1"
        if groups and groups[-1][0] == speaker and item.start - end <= UTTERANCE_PAUSE:
            groups[-1][1].append(item)
            end = max(end, item.end)
        else:
            groups.append((speaker, [item]))
            end = item.end
    return [_utterance(speaker, group) for speaker, group in groups]
