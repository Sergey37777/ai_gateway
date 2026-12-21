"""Multilingual TEDx (OpenSLR 100): выступления и их сегменты.

Раскладка корпуса: `<split>/txt/segments` (строки `seg_id talk_id start end`) и
`<split>/wav/<talk_id>.flac`. Одно выступление считается одним диктором.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class Talk:
    talk_id: str
    audio: Path
    segments: list[tuple[float, float]]


def parse_segments(text: str) -> dict[str, list[tuple[float, float]]]:
    talks: dict[str, list[tuple[float, float]]] = {}
    for line in text.splitlines():
        fields = line.split()
        if len(fields) < 4:
            continue
        talks.setdefault(fields[1], []).append((float(fields[2]), float(fields[3])))
    for segs in talks.values():
        segs.sort()
    return talks


def find_talks(root: Path) -> list[Talk]:
    """Все выступления под `root` (любые split'ы), у которых есть и сегменты, и звук."""
    talks: dict[str, Talk] = {}
    for seg_file in sorted(root.rglob("txt/segments")):
        wav_dir = seg_file.parent.parent / "wav"
        for talk_id, segs in parse_segments(seg_file.read_text(encoding="utf-8")).items():
            audio = wav_dir / f"{talk_id}.flac"
            if audio.exists() and talk_id not in talks:
                talks[talk_id] = Talk(talk_id, audio, segs)
    return [talks[k] for k in sorted(talks)]


def middle_segments(
    segments: list[tuple[float, float]],
    skip_fraction: float = 0.1,
    min_duration: float = 1.0,
    max_duration: float = 20.0,
) -> list[tuple[float, float]]:
    """Сегменты из середины выступления: без первых и последних `skip_fraction` сегментов
    (ведущий, вопросы зала), только длиной `min_duration`–`max_duration`."""
    skip = int(len(segments) * skip_fraction)
    middle = segments[skip : len(segments) - skip] if skip else segments
    return [(s, e) for s, e in middle if min_duration <= e - s <= max_duration]
