"""Разметка спикеров pyannote (community-1) на GPU — только в контейнере на Windows.

    uv run --group pyannote python -m diar.run_pyannote --dataset work/data/ru-clean --mode auto

Токен Hugging Face — из переменной `HF_TOKEN` (файл `.env` передаётся контейнеру через
`--env-file`); веса кэшируются в `HF_HOME`. Звук подаётся в память (без FFmpeg/torchcodec).
"""

from __future__ import annotations

import argparse
import os
import time
from collections.abc import Sequence
from pathlib import Path

import torch
from pyannote.audio import Pipeline

from diar import audio as au
from diar.dataset import Item
from diar.rttm import Segment
from diar.runs import run_dataset

PIPELINE = "pyannote/speaker-diarization-community-1"


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--dataset", type=Path, required=True)
    p.add_argument("--runs", type=Path, default=Path("work/runs"))
    p.add_argument("--mode", choices=["oracle", "auto"], required=True)
    p.add_argument("--device", default="cuda")
    p.add_argument("--limit", type=int, help="только первые N файлов (отладка)")
    a = p.parse_args(argv)

    token = os.environ.get("HF_TOKEN")
    if not token:
        raise SystemExit("нет HF_TOKEN (файл .env прототипа)")
    device = torch.device(a.device)
    started = time.perf_counter()
    pipeline = Pipeline.from_pretrained(PIPELINE, token=token)
    if pipeline is None:
        raise SystemExit(f"не удалось загрузить {PIPELINE}: приняты ли условия на странице модели?")
    pipeline.to(device)
    load_seconds = time.perf_counter() - started
    cuda = device.type == "cuda"

    def diarize(samples: au.Audio, item: Item) -> list[Segment]:
        waveform = torch.from_numpy(samples).unsqueeze(0)
        kwargs = {"num_speakers": item.num_speakers} if a.mode == "oracle" else {}
        output = pipeline({"waveform": waveform, "sample_rate": au.SAMPLE_RATE}, **kwargs)
        if cuda:
            torch.cuda.synchronize()
        # pyannote.audio 4 отдаёт объект с полем speaker_diarization, 3.x — сразу Annotation
        annotation = getattr(output, "speaker_diarization", output)
        return [
            Segment(turn.start, turn.end, str(label))
            for turn, _, label in annotation.itertracks(yield_label=True)
        ]

    def reset_vram() -> None:
        if cuda:
            torch.cuda.reset_peak_memory_stats(device)

    def vram_mb() -> float:
        return torch.cuda.max_memory_allocated(device) / 2**20 if cuda else 0.0

    import pyannote.audio

    meta = {
        "system": "pyannote",
        "mode": a.mode,
        "threshold": None,
        "pipeline": PIPELINE,
        "device": str(device),
        "gpu": torch.cuda.get_device_name(device) if cuda else None,
        "load_seconds": round(load_seconds, 2),
        "pyannote_audio": pyannote.audio.__version__,
        "torch": torch.__version__,
    }
    run_dataset(
        a.dataset,
        a.runs / a.dataset.name / f"pyannote-{a.mode}",
        diarize,
        meta,
        before_file=reset_vram,
        peak_vram_mb=vram_mb if cuda else None,
        limit=a.limit,
    )


if __name__ == "__main__":
    main()
