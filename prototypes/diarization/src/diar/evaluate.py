"""Оценка прогонов: DER и составляющие, число спикеров, скорость, память → `report.md`.

    uv run python -m diar.evaluate --data work/data --runs work/runs --tune-on voxconverse

Порог `auto` для каждой модели sherpa выбирается по набору `--tune-on` (наименьший DER) и
записывается в `<runs>/thresholds.json`; на остальных наборах в отчёт идут только прогоны с
этим порогом. Критерий выбора движка — спека этапа 7.0, §6.
"""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from pyannote.core import Annotation, Timeline
from pyannote.core import Segment as PSegment
from pyannote.metrics.diarization import DiarizationErrorRate

from diar.dataset import read_manifest
from diar.rttm import Segment, read_rttm

# pyannote.metrics: collar — полная ширина зоны вокруг границы; 0.5 = ±0,25 с (как md-eval -c 0.25)
COLLAR = 0.5
DER_MARGIN = 0.03
CONFUSION_RATIO = 1.5
MAX_RTF = 0.3


@dataclass(frozen=True, slots=True)
class Score:
    dataset: str
    name: str
    system: str
    mode: str
    threshold: float | None
    files: int
    complete: bool
    der: float
    der_no_collar: float
    missed: float
    false_alarm: float
    confusion: float
    spk_abs_err: float
    spk_exact: float
    rtf: float
    peak_rss_mb: float
    peak_vram_mb: float | None
    load_seconds: float | None


def to_annotation(uri: str, segments: Sequence[Segment]) -> Annotation:
    ann = Annotation(uri=uri)
    for i, s in enumerate(segments):
        if s.end > s.start:
            ann[PSegment(s.start, s.end), i] = s.speaker
    return ann


def score_run(data: Path, run_dir: Path) -> Score | None:
    meta = json.loads((run_dir / "run.json").read_text(encoding="utf-8"))
    dataset = data / str(meta["dataset"])
    items = {i.uri: i for i in read_manifest(dataset)}
    metrics_file = run_dir / "metrics.jsonl"
    if not metrics_file.exists():
        return None
    rows = [json.loads(x) for x in metrics_file.read_text(encoding="utf-8").splitlines() if x]
    rows = [r for r in rows if r["uri"] in items]
    if not rows:
        return None

    with_collar = DiarizationErrorRate(collar=COLLAR, skip_overlap=False)
    no_collar = DiarizationErrorRate(collar=0.0, skip_overlap=False)
    spk_err: list[int] = []
    for r in rows:
        item = items[r["uri"]]
        ref = to_annotation(item.uri, read_rttm(dataset / item.rttm).get(item.uri, []))
        hyp_file = run_dir / "rttm" / f"{item.uri}.rttm"
        hyp = to_annotation(item.uri, read_rttm(hyp_file).get(item.uri, []))
        uem = Timeline([PSegment(0.0, item.duration)])
        with_collar(ref, hyp, uem=uem)
        no_collar(ref, hyp, uem=uem)
        spk_err.append(abs(int(r["num_speakers"]) - item.num_speakers))

    total = with_collar.accumulated_["total"]
    audio = sum(float(r["audio_seconds"]) for r in rows)
    vram = [float(r["peak_vram_mb"]) for r in rows if r.get("peak_vram_mb") is not None]
    return Score(
        dataset=str(meta["dataset"]),
        name=run_dir.name,
        system=str(meta["system"]),
        mode=str(meta["mode"]),
        threshold=meta.get("threshold"),
        files=len(rows),
        complete=len(rows) == len(items),
        der=abs(with_collar),
        der_no_collar=abs(no_collar),
        missed=with_collar.accumulated_["missed detection"] / total,
        false_alarm=with_collar.accumulated_["false alarm"] / total,
        confusion=with_collar.accumulated_["confusion"] / total,
        spk_abs_err=sum(spk_err) / len(spk_err),
        spk_exact=sum(e == 0 for e in spk_err) / len(spk_err),
        rtf=sum(float(r["seconds"]) for r in rows) / audio,
        peak_rss_mb=max(float(r["peak_rss_mb"]) for r in rows),
        peak_vram_mb=max(vram) if vram else None,
        load_seconds=meta.get("load_seconds"),
    )


def collect(data: Path, runs: Path) -> list[Score]:
    scores = []
    for run_json in sorted(runs.glob("*/*/run.json")):
        score = score_run(data, run_json.parent)
        if score is not None:
            scores.append(score)
    return scores


def choose_thresholds(scores: Sequence[Score], tune_on: str) -> dict[str, float]:
    best: dict[str, Score] = {}
    for s in scores:
        if s.dataset != tune_on or s.mode != "auto" or s.threshold is None or not s.complete:
            continue
        if s.system not in best or s.der < best[s.system].der:
            best[s.system] = s
    return {system: float(s.threshold or 0.0) for system, s in sorted(best.items())}


def shown(
    scores: Sequence[Score], dataset: str, tune_on: str, chosen: dict[str, float]
) -> list[Score]:
    rows = [s for s in scores if s.dataset == dataset]
    if dataset != tune_on:
        rows = [
            s
            for s in rows
            if s.threshold is None or abs(s.threshold - chosen.get(s.system, -1.0)) < 1e-9
        ]
    return sorted(rows, key=lambda s: (s.system, s.mode, s.threshold or 0.0))


def pct(x: float) -> str:
    return f"{100 * x:.1f}"


def table(rows: Sequence[Score]) -> list[str]:
    out = [
        "| Прогон | Файлов | DER, % | DER без воротника, % | Пропуск | Ложная речь | Путаница "
        "| Ошибка числа спикеров | Точно, % | RTF | RAM, МБ | VRAM, МБ |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for s in rows:
        files = f"{s.files}" + ("" if s.complete else " (не все)")
        vram = f"{s.peak_vram_mb:.0f}" if s.peak_vram_mb is not None else "—"
        out.append(
            f"| {s.name} | {files} | {pct(s.der)} | {pct(s.der_no_collar)} | {pct(s.missed)} "
            f"| {pct(s.false_alarm)} | {pct(s.confusion)} | {s.spk_abs_err:.2f} "
            f"| {pct(s.spk_exact)} | {s.rtf:.3f} | {s.peak_rss_mb:.0f} | {vram} |"
        )
    return out


def verdict(scores: Sequence[Score], targets: Sequence[str], chosen: dict[str, float]) -> list[str]:
    """Сравнение лучшей sherpa (auto, выбранный порог) с pyannote auto на наборах `targets`."""

    def auto(dataset: str, system: str) -> Score | None:
        for s in scores:
            if s.dataset == dataset and s.system == system and s.mode == "auto" and s.complete:
                if system == "pyannote" or s.threshold == chosen.get(system):
                    return s
        return None

    lines: list[str] = []
    pyannote = {d: auto(d, "pyannote") for d in targets}
    if any(v is None for v in pyannote.values()):
        return ["Нет полных прогонов `pyannote-auto` на всех наборах: вывод не делается."]
    candidates = []
    for system in chosen:
        runs = {d: auto(d, system) for d in targets}
        if all(v is not None for v in runs.values()):
            mean = sum(r.der for r in runs.values() if r is not None) / len(runs)
            candidates.append((mean, system, runs))
    if not candidates:
        return ["Нет полных прогонов sherpa `auto` с выбранным порогом: вывод не делается."]
    _, best_system, best_runs = min(candidates, key=lambda c: c[0])

    ok = True
    lines.append(f"Лучшая sherpa: **{best_system}** (порог {chosen[best_system]:.2f}).")
    lines.append("")
    lines.append(
        "| Набор | DER sherpa | DER pyannote | Разница, п. п. | Путаница sherpa / pyannote |"
    )
    lines.append("|---|---|---|---|---|")
    for d in targets:
        sh, py = best_runs[d], pyannote[d]
        assert sh is not None and py is not None
        diff = sh.der - py.der
        ratio = sh.confusion / py.confusion if py.confusion > 0 else float("inf")
        ok &= diff <= DER_MARGIN and (sh.confusion <= py.confusion or ratio <= CONFUSION_RATIO)
        lines.append(f"| {d} | {pct(sh.der)} | {pct(py.der)} | {100 * diff:+.1f} | {ratio:.2f} |")
    rtf = max(r.rtf for r in best_runs.values() if r is not None)
    lines.append("")
    lines.append(
        f"Критерий: DER хуже не более чем на {100 * DER_MARGIN:.0f} п. п. и путаница не более "
        f"чем в {CONFUSION_RATIO} раза — **{'выполнен' if ok else 'не выполнен'}**; "
        f"RTF sherpa {rtf:.3f} (предел {MAX_RTF}) — **{'да' if rtf <= MAX_RTF else 'нет'}**."
    )
    lines.append("")
    lines.append(f"Рекомендация: **{'sherpa-onnx' if ok else 'pyannote'}**.")
    return lines


def report(
    scores: Sequence[Score], tune_on: str, targets: Sequence[str], chosen: dict[str, float]
) -> str:
    out = ["# Разметка спикеров: sherpa-onnx против pyannote", ""]
    out += ["## Итог", ""] + verdict(scores, targets, chosen) + [""]
    out += [f"## Пороги `auto` (выбраны по {tune_on})", ""]
    out += [f"- {system}: {t:.2f}" for system, t in chosen.items()] or ["- нет"]
    out.append("")
    for dataset in sorted({s.dataset for s in scores}):
        out += [f"## {dataset}", ""] + table(shown(scores, dataset, tune_on, chosen)) + [""]
    out += [
        "DER — с воротником ±0,25 с, наложения учитываются; пропуск, ложная речь и путаница — "
        "доли от длительности эталонной речи (с воротником). RTF — время обработки / длительность "
        "записи (без загрузки модели); у сетки порогов `auto` на VoxConverse прогоны шли "
        "параллельно — их RTF не показателен, скорость — по `oracle`. RAM — пик процесса, "
        "VRAM — пик torch.",
        "",
    ]
    return "\n".join(out)


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--data", type=Path, default=Path("work/data"))
    p.add_argument("--runs", type=Path, default=Path("work/runs"))
    p.add_argument("--tune-on", default="voxconverse")
    p.add_argument("--targets", nargs="+", default=["ru-clean", "ru-call"])
    p.add_argument("--out", type=Path, default=Path("work/report.md"))
    a = p.parse_args(argv)

    scores = collect(a.data, a.runs)
    chosen = choose_thresholds(scores, a.tune_on)
    (a.runs / "thresholds.json").write_text(json.dumps(chosen, indent=1), encoding="utf-8")
    a.out.write_text(report(scores, a.tune_on, a.targets, chosen), encoding="utf-8")
    print(f"прогонов: {len(scores)}, пороги: {chosen}, отчёт: {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
