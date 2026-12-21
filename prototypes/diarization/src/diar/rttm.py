"""Сегменты «спикер: с–по» и формат RTTM (NIST), в котором хранятся эталон и ответы систем."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class Segment:
    start: float
    end: float
    speaker: str

    @property
    def duration(self) -> float:
        return self.end - self.start


def merge_adjacent(segments: Iterable[Segment], max_gap: float = 0.0) -> list[Segment]:
    """Склеивает сегменты одного спикера, между которыми пауза не больше `max_gap`.

    Склеиваются только соседние по времени сегменты одного спикера; сегменты других спикеров
    между ними (в том числе наложения) склейку запрещают.
    """
    result: list[Segment] = []
    for seg in sorted(segments, key=lambda s: (s.start, s.end)):
        prev = result[-1] if result else None
        if prev is not None and prev.speaker == seg.speaker and seg.start - prev.end <= max_gap:
            result[-1] = Segment(prev.start, max(prev.end, seg.end), prev.speaker)
        else:
            result.append(seg)
    return result


def format_rttm(uri: str, segments: Iterable[Segment]) -> str:
    lines = [
        f"SPEAKER {uri} 1 {s.start:.3f} {s.duration:.3f} <NA> <NA> {s.speaker} <NA> <NA>"
        for s in sorted(segments, key=lambda s: (s.start, s.end, s.speaker))
        if s.duration > 0
    ]
    return "".join(line + "\n" for line in lines)


def write_rttm(path: Path, uri: str, segments: Iterable[Segment]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(format_rttm(uri, segments), encoding="utf-8")


def parse_rttm(text: str) -> dict[str, list[Segment]]:
    """Разбирает RTTM: `uri → сегменты` (учитываются только строки SPEAKER)."""
    result: dict[str, list[Segment]] = {}
    for lineno, raw in enumerate(text.splitlines(), start=1):
        fields = raw.split()
        if not fields or fields[0] != "SPEAKER":
            continue
        if len(fields) < 8:
            raise ValueError(f"RTTM, строка {lineno}: мало полей: {raw!r}")
        uri, start, duration, speaker = fields[1], float(fields[3]), float(fields[4]), fields[7]
        result.setdefault(uri, []).append(Segment(start, start + duration, speaker))
    return result


def read_rttm(path: Path) -> dict[str, list[Segment]]:
    return parse_rttm(path.read_text(encoding="utf-8"))
