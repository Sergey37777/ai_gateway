"""Весь эксперимент по шагам (спека 7.0, §5–6) — для запуска в фоне на Windows:

    scripts/win-experiment.sh            # docker run -d … python -m diar.experiment

1. sherpa (3 модели) на VoxConverse: `oracle` (последовательно — по нему меряется скорость) и
   сетка порогов `auto` (параллельно по `--jobs` процессов: RTF этих прогонов не показателен);
2. оценка → пороги в `work/runs/thresholds.json`;
3. sherpa на ru-clean / ru-call: `oracle` и `auto` с выбранным порогом;
4. pyannote (GPU) на всех наборах: `oracle` и `auto`;
5. итоговый `work/report.md`.

Каждый прогон — отдельный процесс (честный пик памяти); готовые файлы прогона пропускаются,
поэтому прерванный эксперимент продолжается повторным запуском.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from collections.abc import Sequence
from pathlib import Path

from diar.run_sherpa import EMBEDDINGS

TUNE = "voxconverse"
TARGETS = ("ru-clean", "ru-call")
GRID = ("0.30", "0.45", "0.60", "0.75", "0.90")


def step(title: str, args: list[str]) -> None:
    started = time.perf_counter()
    print(f"=== {title}", flush=True)
    subprocess.run([sys.executable, "-m", *args], check=True)
    print(f"=== {title}: {time.perf_counter() - started:.0f} с", flush=True)


def parallel(title: str, commands: list[list[str]], jobs: int) -> None:
    """Команды по `jobs` штук одновременно; любая упавшая — ошибка эксперимента."""
    started = time.perf_counter()
    print(f"=== {title} ({len(commands)} прогонов по {jobs})", flush=True)
    pending = list(commands)
    running: list[subprocess.Popen[bytes]] = []
    while pending or running:
        while pending and len(running) < jobs:
            running.append(subprocess.Popen([sys.executable, "-m", *pending.pop(0)]))
        time.sleep(2)
        for proc in [r for r in running if r.poll() is not None]:
            running.remove(proc)
            if proc.returncode != 0:
                raise SystemExit(f"прогон упал: {proc.args}")
    print(f"=== {title}: {time.perf_counter() - started:.0f} с", flush=True)


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--data", type=Path, default=Path("work/data"))
    p.add_argument("--runs", type=Path, default=Path("work/runs"))
    p.add_argument("--threads", type=int, default=8)
    p.add_argument("--jobs", type=int, default=4, help="параллельных прогонов сетки порогов")
    p.add_argument("--skip-pyannote", action="store_true")
    a = p.parse_args(argv)
    threads = ["--threads", str(a.threads)]
    tune = str(a.data / TUNE)

    for embedding in EMBEDDINGS:
        base = ["diar.run_sherpa", "--embedding", embedding, *threads]
        step(f"sherpa {embedding} oracle {TUNE}", [*base, "--dataset", tune, "--mode", "oracle"])
    per_job = ["--threads", str(max(1, a.threads * 2 // a.jobs))]
    grid = [
        [
            "diar.run_sherpa",
            "--embedding",
            e,
            *per_job,
            "--dataset",
            tune,
            "--mode",
            "auto",
            "--threshold",
            t,
        ]
        for e in EMBEDDINGS
        for t in GRID
    ]
    parallel(f"sherpa auto {TUNE}: сетка порогов", grid, a.jobs)
    step("оценка (пороги)", ["diar.evaluate", "--tune-on", TUNE])
    chosen: dict[str, float] = json.loads((a.runs / "thresholds.json").read_text())

    for dataset in TARGETS:
        path = str(a.data / dataset)
        for embedding in EMBEDDINGS:
            base = ["diar.run_sherpa", "--embedding", embedding, *threads, "--dataset", path]
            step(f"sherpa {embedding} oracle {dataset}", [*base, "--mode", "oracle"])
            threshold = chosen.get(f"sherpa-{embedding}")
            if threshold is not None:
                step(
                    f"sherpa {embedding} auto {dataset}",
                    [*base, "--mode", "auto", "--threshold", f"{threshold:.2f}"],
                )

    if not a.skip_pyannote:
        for dataset in (TUNE, *TARGETS):
            for mode in ("oracle", "auto"):
                step(
                    f"pyannote {mode} {dataset}",
                    ["diar.run_pyannote", "--dataset", str(a.data / dataset), "--mode", mode],
                )

    step("оценка (отчёт)", ["diar.evaluate", "--tune-on", TUNE])
    print("=== готово: work/report.md", flush=True)


if __name__ == "__main__":
    main()
