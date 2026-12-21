"""Загрузка данных и моделей прототипа.

    uv run python -m diar.fetch models                 # модели sherpa-onnx (~170 МБ)
    uv run python -m diar.fetch voxconverse            # отбор из VoxConverse dev (~2,3 ГБ архив)
    uv run python -m diar.fetch mtedx [--variant ru]   # mTEDx ru-en (2,3 ГБ) или полный ru (10 ГБ)

Архивы скачиваются в `<work>/raw/` с докачкой и после распаковки удаляются
(кроме `--keep-archives`).
"""

from __future__ import annotations

import argparse
import shutil
import sys
import tarfile
import urllib.error
import urllib.request
import zipfile
from collections.abc import Sequence
from pathlib import Path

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
# оригинал (robots.ox.ac.uk) с декабря 2026 отвечает 401 — сначала зеркало KAIST
VOX_AUDIO_URLS = (
    "https://mm.kaist.ac.kr/datasets/voxconverse/data/voxconverse_dev_wav.zip",
    "https://www.robots.ox.ac.uk/~vgg/data/voxconverse/data/voxconverse_dev_wav.zip",
)
VOX_LABELS_URL = "https://github.com/joonson/voxconverse/archive/refs/heads/master.zip"
MTEDX_URL = "https://www.openslr.org/resources/100/mtedx_{variant}.tgz"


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


def download_any(urls: Sequence[str], dest: Path) -> Path:
    """Пробует адреса по очереди; ошибка HTTP/сети на одном — переход к следующему."""
    for url in urls:
        try:
            return download(url, dest)
        except (urllib.error.URLError, TimeoutError) as e:
            print(f"  {url}: {e}", file=sys.stderr)
    raise SystemExit(f"{dest.name}: ни один адрес не ответил")


def fetch_models(work: Path) -> None:
    models = work / "models"
    archive = download(SEGMENTATION_URL, work / "raw" / "segmentation.tar.bz2")
    with tarfile.open(archive, "r:bz2") as tar:
        tar.extractall(models, filter="data")
    archive.unlink()
    for name in EMBEDDINGS.values():
        download(EMBEDDING_URL.format(name=name), models / name)
    print(f"модели: {models}", file=sys.stderr)


def fetch_voxconverse(work: Path, count: int, min_s: float, max_s: float, keep: bool) -> None:
    raw, root = work / "raw", work / "data" / "voxconverse"
    labels_zip = download(VOX_LABELS_URL, raw / "voxconverse-labels.zip")
    with zipfile.ZipFile(labels_zip) as z:
        labels = {
            Path(n).stem: z.read(n).decode("utf-8")
            for n in z.namelist()
            if "/dev/" in n and n.endswith(".rttm")
        }
    if not labels:
        raise SystemExit("в репозитории VoxConverse не нашлось dev/*.rttm")
    candidates = []
    for uri, text in sorted(labels.items()):
        segs = next(iter(parse_rttm(text).values()), [])
        if 2 <= len({s.speaker for s in segs}) <= 4:
            candidates.append((uri, segs))

    audio_zip = download_any(VOX_AUDIO_URLS, raw / "voxconverse_dev_wav.zip")
    items: list[Item] = []
    with zipfile.ZipFile(audio_zip) as z:
        members = {Path(n).stem: n for n in z.namelist() if n.endswith(".wav")}
        for uri, segs in candidates:
            if len(items) == count or uri not in members:
                continue
            target = root / "audio" / f"{uri}.wav"
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(members[uri]) as src, target.open("wb") as dst:
                shutil.copyfileobj(src, dst)
            dur = au.duration(target)
            if not min_s <= dur <= max_s:
                target.unlink()
                continue
            write_rttm(root / "rttm" / f"{uri}.rttm", uri, segs)
            speakers = len({s.speaker for s in segs})
            items.append(Item(uri, f"audio/{uri}.wav", f"rttm/{uri}.rttm", speakers, dur))
            print(f"  {uri}: {dur / 60:.1f} мин, {speakers} спикера", file=sys.stderr)
    write_manifest(root, items)
    (root / "selection.txt").write_text("".join(i.uri + "\n" for i in items), encoding="utf-8")
    if not keep:
        audio_zip.unlink()
        labels_zip.unlink()
    hours = sum(i.duration for i in items) / 3600
    print(f"VoxConverse: {len(items)} записей, {hours:.1f} ч → {root}", file=sys.stderr)


def fetch_mtedx(work: Path, variant: str, keep: bool) -> None:
    archive = download(MTEDX_URL.format(variant=variant), work / "raw" / f"mtedx_{variant}.tgz")
    target = work / "raw" / "mtedx"
    with tarfile.open(archive, "r|gz") as tar:
        for member in tar:
            if member.name.endswith("/txt/segments") or (
                "/wav/" in member.name and member.name.endswith(".flac")
            ):
                tar.extract(member, target, filter="data")
    if not keep:
        archive.unlink()
    talks = find_talks(target)
    long_enough = [t for t in talks if sum(e - s for s, e in middle_segments(t.segments)) >= 300]
    print(
        f"mTEDx {variant}: выступлений {len(talks)}, с речью ≥ 5 мин — {len(long_enough)}",
        file=sys.stderr,
    )


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--work", type=Path, default=Path("work"))
    p.add_argument("--keep-archives", action="store_true")
    sub = p.add_subparsers(dest="what", required=True)
    sub.add_parser("models")
    vox = sub.add_parser("voxconverse")
    vox.add_argument("--count", type=int, default=20)
    vox.add_argument("--min-seconds", type=float, default=180.0)
    vox.add_argument("--max-seconds", type=float, default=900.0)
    mt = sub.add_parser("mtedx")
    mt.add_argument("--variant", choices=["ru-en", "ru"], default="ru-en")
    a = p.parse_args(argv)
    if a.what == "models":
        fetch_models(a.work)
    elif a.what == "voxconverse":
        fetch_voxconverse(a.work, a.count, a.min_seconds, a.max_seconds, a.keep_archives)
    else:
        fetch_mtedx(a.work, a.variant, a.keep_archives)


if __name__ == "__main__":
    main()
