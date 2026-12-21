"""Загрузка данных и моделей прототипа.

    uv run python -m diar.fetch models          # модели sherpa-onnx (~150 МБ)
    uv run python -m diar.fetch voxconverse     # VoxConverse dev с Hugging Face, отбор 2–4 спикера
    uv run python -m diar.fetch mtedx           # mTEDx ru с Hugging Face (несколько файлов parquet)

Оригинальные источники (robots.ox.ac.uk, зеркало KAIST, openslr.org) с продакшн-машины
недоступны или очень медленные (декабрь 2026) — данные берутся с зеркал на Hugging Face
(`diarizers-community/voxconverse`, `deepdml/mtedx`), разметка VoxConverse — из GitHub.
Архивы и parquet скачиваются в `<work>/raw/` с докачкой и после разбора удаляются.
"""

from __future__ import annotations

import argparse
import io
import sys
import tarfile
import urllib.error
import urllib.request
import zipfile
from collections.abc import Iterator, Sequence
from pathlib import Path

import numpy as np
import pyarrow.parquet as pq
import soundfile as sf

from diar import audio as au
from diar.dataset import Item, write_manifest
from diar.mtedx import find_talks, middle_segments
from diar.rttm import parse_rttm, write_rttm
from diar.run_sherpa import EMBEDDINGS

SHERPA = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
SEGMENTATION_URL = (
    f"{SHERPA}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2"
)
# опечатка «recongition» — в настоящем имени релиза
EMBEDDING_URL = f"{SHERPA}/speaker-recongition-models/{{name}}"
HF = "https://huggingface.co/datasets"
VOX_SHARDS = [f"data/dev-0000{i}-of-00005.parquet" for i in range(5)]
VOX_HF = HF + "/diarizers-community/voxconverse/resolve/main/{shard}"
VOX_LABELS_URL = "https://github.com/joonson/voxconverse/archive/refs/heads/master.zip"
MTEDX_HF = HF + "/deepdml/mtedx/resolve/main/{shard}"
MTEDX_SHARDS = [
    "ru/test-00000-of-00001.parquet",
    "ru/valid-00000-of-00001.parquet",
    *(f"ru/train-{i:05d}-of-00018.parquet" for i in range(18)),
]


def download(url: str, dest: Path) -> Path:
    """Скачивает с докачкой (HTTP Range); уже скачанный целиком файл не трогает."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    if dest.exists():
        return dest
    have = part.stat().st_size if part.exists() else 0
    request = urllib.request.Request(url, headers={"User-Agent": "diar-prototype"})
    if have:
        request.add_header("Range", f"bytes={have}-")
    with urllib.request.urlopen(request, timeout=60) as response:
        if have and response.status != 206:
            have = 0  # сервер не умеет докачку — заново
        total = have + int(response.headers.get("Content-Length", 0))
        step = max(total // 20, 1)
        mark = have
        with part.open("ab" if have else "wb") as f:
            while chunk := response.read(1 << 20):
                f.write(chunk)
                have += len(chunk)
                if total and have - mark >= step:
                    mark = have
                    print(
                        f"  {dest.name}: {100 * have // total}% ({have >> 20} МБ)", file=sys.stderr
                    )
    if total and have != total:
        # соединение оборвалось без ошибки: .part остаётся, повторный запуск докачает
        raise SystemExit(f"{dest.name}: получено {have} из {total} байт — запустите ещё раз")
    part.rename(dest)
    return dest


def fetch_models(work: Path) -> None:
    models = work / "models"
    archive = download(SEGMENTATION_URL, work / "raw" / "segmentation.tar.bz2")
    with tarfile.open(archive, "r:bz2") as tar:
        tar.extractall(models, filter="data")
    archive.unlink()
    for name in EMBEDDINGS.values():
        download(EMBEDDING_URL.format(name=name), models / name)
    print(f"модели: {models}", file=sys.stderr)


def decode(blob: bytes) -> au.Audio:
    data, sr = sf.read(io.BytesIO(blob), dtype="float32", always_2d=False)
    return au.to_mono16k(data, sr)


def parquet_rows(path: Path, columns: list[str]) -> Iterator[dict[str, object]]:
    """Строки parquet пачками — файл целиком в память не читается."""
    for batch in pq.ParquetFile(path).iter_batches(batch_size=16, columns=columns):
        yield from batch.to_pylist()


def audio_blob(row: dict[str, object]) -> tuple[bytes, str]:
    audio = row.get("audio")
    if not isinstance(audio, dict) or not isinstance(audio.get("bytes"), bytes):
        raise ValueError("в строке parquet нет звука")
    return audio["bytes"], str(audio.get("path") or "")


def fetch_voxconverse(work: Path, count: int, min_s: float, max_s: float) -> None:
    raw, root = work / "raw", work / "data" / "voxconverse"
    labels_zip = download(VOX_LABELS_URL, raw / "voxconverse-labels.zip")
    with zipfile.ZipFile(labels_zip) as z:
        labels = {
            Path(n).stem: next(iter(parse_rttm(z.read(n).decode("utf-8")).values()), [])
            for n in z.namelist()
            if "/dev/" in n and n.endswith(".rttm")
        }
    if not labels:
        raise SystemExit("в репозитории VoxConverse не нашлось dev/*.rttm")
    wanted = {u for u, segs in labels.items() if 2 <= len({s.speaker for s in segs}) <= 4}
    items: list[Item] = []
    for shard in VOX_SHARDS:
        if len(items) >= count:
            break
        path = download(VOX_HF.format(shard=shard), raw / "voxconverse" / Path(shard).name)
        for row in parquet_rows(path, ["audio"]):
            blob, name = audio_blob(row)
            uri = Path(name).stem
            if uri not in wanted or len(items) >= count:
                continue
            samples = decode(blob)
            dur = samples.size / au.SAMPLE_RATE
            if not min_s <= dur <= max_s:
                continue
            au.save(root / "audio" / f"{uri}.wav", samples)
            segs = labels[uri]
            write_rttm(root / "rttm" / f"{uri}.rttm", uri, segs)
            speakers = len({s.speaker for s in segs})
            items.append(Item(uri, f"audio/{uri}.wav", f"rttm/{uri}.rttm", speakers, dur))
            print(f"  {uri}: {dur / 60:.1f} мин, {speakers} спикера", file=sys.stderr)
        path.unlink()
    items.sort(key=lambda i: i.uri)
    write_manifest(root, items)
    (root / "selection.txt").write_text("".join(i.uri + "\n" for i in items), encoding="utf-8")
    labels_zip.unlink()
    hours = sum(i.duration for i in items) / 3600
    print(f"VoxConverse: {len(items)} записей, {hours:.1f} ч → {root}", file=sys.stderr)


def fetch_mtedx(work: Path, shards: int, min_talks: int) -> None:
    """Сегменты выступлений из parquet → раскладка как у OpenSLR: `wav/<talk>.flac` (сегменты
    на своих местах, между ними тишина) и `txt/segments`; дальше работает `build_ru`."""
    raw = work / "raw"
    pieces = raw / "mtedx-pieces"
    target = raw / "mtedx" / "hf"
    for shard in MTEDX_SHARDS[:shards]:
        path = download(MTEDX_HF.format(shard=shard), raw / "mtedx-parquet" / Path(shard).name)
        columns = ["audio", "talk_id", "segment_id", "start", "end"]
        for row in parquet_rows(path, columns):
            blob, _ = audio_blob(row)
            talk = str(row["talk_id"])
            start, end = float(str(row["start"])), float(str(row["end"]))
            out = pieces / talk / f"{start:010.3f}_{end:010.3f}.flac"
            out.parent.mkdir(parents=True, exist_ok=True)
            sf.write(str(out), decode(blob), au.SAMPLE_RATE, format="FLAC")
        path.unlink()
        talks = sum(1 for _ in pieces.iterdir()) if pieces.exists() else 0
        print(f"  {shard}: выступлений пока {talks}", file=sys.stderr)

    lines = []
    (target / "wav").mkdir(parents=True, exist_ok=True)
    for talk_dir in sorted(pieces.iterdir()):
        parts = sorted(talk_dir.glob("*.flac"))
        spans = [tuple(float(x) for x in p.stem.split("_")) for p in parts]
        length = int(max(e for _, e in spans) * au.SAMPLE_RATE) + au.SAMPLE_RATE
        talk_audio = np.zeros(length, dtype=np.float32)
        for (start, end), part in zip(spans, parts, strict=True):
            clip = au.load(part)
            at = int(start * au.SAMPLE_RATE)
            talk_audio[at : at + clip.size] = clip[: length - at]
            lines.append(f"{talk_dir.name}_{start:.2f} {talk_dir.name} {start:.2f} {end:.2f}")
        sf.write(str(target / "wav" / f"{talk_dir.name}.flac"), talk_audio, au.SAMPLE_RATE)
        for part in parts:
            part.unlink()
        talk_dir.rmdir()
    (target / "txt").mkdir(parents=True, exist_ok=True)
    (target / "txt" / "segments").write_text("\n".join(lines) + "\n", encoding="utf-8")
    talks = find_talks(raw / "mtedx")
    long_enough = [t for t in talks if sum(e - s for s, e in middle_segments(t.segments)) >= 300]
    print(
        f"mTEDx ru: выступлений {len(talks)}, с речью ≥ 5 мин — {len(long_enough)}", file=sys.stderr
    )
    if len(long_enough) < min_talks:
        print(f"мало выступлений (< {min_talks}) — запустите с --shards больше", file=sys.stderr)


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--work", type=Path, default=Path("work"))
    sub = p.add_subparsers(dest="what", required=True)
    sub.add_parser("models")
    vox = sub.add_parser("voxconverse")
    vox.add_argument("--count", type=int, default=20)
    vox.add_argument("--min-seconds", type=float, default=180.0)
    vox.add_argument("--max-seconds", type=float, default=900.0)
    mt = sub.add_parser("mtedx")
    mt.add_argument("--shards", type=int, default=5, help="сколько файлов parquet (по ~400 МБ)")
    mt.add_argument("--min-talks", type=int, default=20)
    a = p.parse_args(argv)
    if a.what == "models":
        fetch_models(a.work)
    elif a.what == "voxconverse":
        fetch_voxconverse(a.work, a.count, a.min_seconds, a.max_seconds)
    else:
        fetch_mtedx(a.work, a.shards, a.min_talks)


if __name__ == "__main__":
    main()
