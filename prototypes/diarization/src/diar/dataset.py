"""Набор записей: `manifest.jsonl` в каталоге набора, по строке на запись.

Пути в манифесте — относительно каталога набора, чтобы набор можно было переносить
(Mac ↔ Windows, внутрь контейнера).
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from pathlib import Path

MANIFEST = "manifest.jsonl"


@dataclass(frozen=True, slots=True)
class Item:
    uri: str
    audio: str
    rttm: str
    num_speakers: int
    duration: float


def write_manifest(root: Path, items: Iterable[Item]) -> None:
    root.mkdir(parents=True, exist_ok=True)
    lines = [json.dumps(asdict(i), ensure_ascii=False) for i in items]
    (root / MANIFEST).write_text("".join(line + "\n" for line in lines), encoding="utf-8")


def read_manifest(root: Path) -> list[Item]:
    items = []
    for line in (root / MANIFEST).read_text(encoding="utf-8").splitlines():
        if line.strip():
            d = json.loads(line)
            items.append(
                Item(
                    uri=str(d["uri"]),
                    audio=str(d["audio"]),
                    rttm=str(d["rttm"]),
                    num_speakers=int(d["num_speakers"]),
                    duration=float(d["duration"]),
                )
            )
    return items
