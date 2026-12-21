"""Прогон системы разметки по набору: RTTM ответов, время и память на каждый файл.

Каталог прогона: `<runs>/<набор>/<имя прогона>/` — `rttm/*.rttm`, `metrics.jsonl` (строка на
файл), `run.json` (система, режим, порог, модели, время загрузки). Прерванный прогон
продолжается с места остановки: файлы, уже записанные в `metrics.jsonl`, пропускаются.
"""

from __future__ import annotations

import json
import resource
import sys
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path

from diar import audio as au
from diar.dataset import Item, read_manifest
from diar.rttm import Segment, write_rttm

Diarize = Callable[[au.Audio, Item], list[Segment]]


@dataclass(frozen=True, slots=True)
class FileMetrics:
    uri: str
    audio_seconds: float
    seconds: float
    rtf: float
    num_speakers: int
    peak_rss_mb: float
    peak_vram_mb: float | None


def peak_rss_mb() -> float:
    """Пиковая память процесса с его запуска (ru_maxrss: байты на macOS, КБ на Linux)."""
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak / 2**20 if sys.platform == "darwin" else peak / 2**10


def done_uris(metrics_file: Path) -> set[str]:
    if not metrics_file.exists():
        return set()
    return {
        str(json.loads(line)["uri"])
        for line in metrics_file.read_text(encoding="utf-8").splitlines()
        if line.strip()
    }


def run_dataset(
    dataset: Path,
    run_dir: Path,
    diarize: Diarize,
    meta: Mapping[str, object],
    *,
    before_file: Callable[[], None] | None = None,
    peak_vram_mb: Callable[[], float] | None = None,
    limit: int | None = None,
) -> None:
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / "run.json").write_text(
        json.dumps({**meta, "dataset": dataset.name}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    metrics_file = run_dir / "metrics.jsonl"
    done = done_uris(metrics_file)
    items = read_manifest(dataset)[:limit]
    for n, item in enumerate(items, start=1):
        if item.uri in done:
            continue
        samples = au.load(dataset / item.audio)
        if before_file is not None:
            before_file()
        started = time.perf_counter()
        segments = diarize(samples, item)
        seconds = time.perf_counter() - started
        write_rttm(run_dir / "rttm" / f"{item.uri}.rttm", item.uri, segments)
        m = FileMetrics(
            uri=item.uri,
            audio_seconds=round(samples.size / au.SAMPLE_RATE, 3),
            seconds=round(seconds, 3),
            rtf=round(seconds / (samples.size / au.SAMPLE_RATE), 4),
            num_speakers=len({s.speaker for s in segments}),
            peak_rss_mb=round(peak_rss_mb(), 1),
            peak_vram_mb=round(peak_vram_mb(), 1) if peak_vram_mb is not None else None,
        )
        with metrics_file.open("a", encoding="utf-8") as f:
            f.write(json.dumps(asdict(m), ensure_ascii=False) + "\n")
        print(
            f"[{n}/{len(items)}] {item.uri}: {m.seconds:.1f} с, RTF {m.rtf:.3f}, "
            f"спикеров {m.num_speakers} (эталон {item.num_speakers})",
            file=sys.stderr,
        )
