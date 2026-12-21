"""Разметка спикеров sherpa-onnx (CPU): сегментация pyannote-3.0 (ONNX) + эмбеддинги голоса.

    uv run python -m diar.run_sherpa --dataset work/data/voxconverse --embedding titanet \\
        --mode auto --threshold 0.4 0.5 0.6

Режимы: `oracle` — число спикеров из эталона; `auto` — порог кластеризации (каждый порог —
отдельный прогон `<embedding>-auto-t<порог>`).
"""

from __future__ import annotations

import argparse
import os
import time
from collections.abc import Sequence
from pathlib import Path

import sherpa_onnx

from diar import audio as au
from diar.dataset import Item
from diar.rttm import Segment
from diar.runs import Diarize, run_dataset

SEGMENTATION = "sherpa-onnx-pyannote-segmentation-3-0/model.onnx"
EMBEDDINGS = {
    "eres2net": "3dspeaker_speech_eres2net_base_200k_sv_zh-cn_16k-common.onnx",
    "wespeaker": "wespeaker_en_voxceleb_resnet34_LM.onnx",
    "titanet": "nemo_en_titanet_large.onnx",
}


def make_config(
    models: Path, embedding: str, threads: int, num_clusters: int, threshold: float
) -> sherpa_onnx.OfflineSpeakerDiarizationConfig:
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(
                model=str(models / SEGMENTATION)
            ),
            num_threads=threads,
        ),
        embedding=sherpa_onnx.SpeakerEmbeddingExtractorConfig(
            model=str(models / EMBEDDINGS[embedding]), num_threads=threads
        ),
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=num_clusters, threshold=threshold),
    )
    if not config.validate():
        raise SystemExit(f"неверная конфигурация sherpa-onnx (модели в {models}?)")
    return config


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--dataset", type=Path, required=True)
    p.add_argument("--models", type=Path, default=Path("work/models"))
    p.add_argument("--runs", type=Path, default=Path("work/runs"))
    p.add_argument("--embedding", choices=sorted(EMBEDDINGS), required=True)
    p.add_argument("--mode", choices=["oracle", "auto"], required=True)
    p.add_argument("--threshold", type=float, nargs="+", default=[0.5])
    p.add_argument("--threads", type=int, default=os.cpu_count() or 4)
    p.add_argument("--limit", type=int, help="только первые N файлов (отладка)")
    a = p.parse_args(argv)

    started = time.perf_counter()
    sd = sherpa_onnx.OfflineSpeakerDiarization(
        make_config(a.models, a.embedding, a.threads, -1, a.threshold[0])
    )
    load_seconds = time.perf_counter() - started
    if sd.sample_rate != au.SAMPLE_RATE:
        raise SystemExit(f"sherpa-onnx ждёт {sd.sample_rate} Гц, а наборы — {au.SAMPLE_RATE}")

    def diarize_with(threshold: float) -> tuple[str, dict[str, object], Diarize]:
        def diarize(samples: au.Audio, item: Item) -> list[Segment]:
            clusters = item.num_speakers if a.mode == "oracle" else -1
            sd.set_config(make_config(a.models, a.embedding, a.threads, clusters, threshold))
            result = sd.process(samples).sort_by_start_time()
            return [Segment(r.start, r.end, f"spk{r.speaker}") for r in result]

        name = f"sherpa-{a.embedding}-{a.mode}"
        if a.mode == "auto":
            name += f"-t{threshold:.2f}"
        meta: dict[str, object] = {
            "system": f"sherpa-{a.embedding}",
            "mode": a.mode,
            "threshold": threshold if a.mode == "auto" else None,
            "segmentation": SEGMENTATION,
            "embedding": EMBEDDINGS[a.embedding],
            "threads": a.threads,
            "device": "cpu",
            "load_seconds": round(load_seconds, 2),
            "sherpa_onnx": sherpa_onnx.__version__,
        }
        return name, meta, diarize

    thresholds = a.threshold if a.mode == "auto" else a.threshold[:1]
    for threshold in thresholds:
        name, meta, diarize = diarize_with(threshold)
        run_dataset(a.dataset, a.runs / a.dataset.name / name, diarize, meta, limit=a.limit)


if __name__ == "__main__":
    main()
