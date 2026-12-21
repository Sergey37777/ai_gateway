import json

import pytest

from diar.dataset import Item, write_manifest
from diar.evaluate import choose_thresholds, collect, report, score_run
from diar.rttm import Segment, write_rttm

REF = [Segment(0, 10, "A"), Segment(10, 20, "B"), Segment(20, 30, "A")]


def make_dataset(data, name):
    root = data / name
    write_rttm(root / "rttm" / "f1.rttm", "f1", REF)
    write_manifest(root, [Item("f1", "audio/f1.wav", "rttm/f1.rttm", 2, 30.0)])


def make_run(runs, dataset, name, system, mode, threshold, hyp, seconds=3.0, vram=None):
    d = runs / dataset / name
    write_rttm(d / "rttm" / "f1.rttm", "f1", hyp)
    meta = {
        "system": system,
        "mode": mode,
        "threshold": threshold,
        "dataset": dataset,
        "load_seconds": 1.0,
    }
    (d / "run.json").write_text(json.dumps(meta))
    row = {
        "uri": "f1",
        "audio_seconds": 30.0,
        "seconds": seconds,
        "rtf": seconds / 30,
        "num_speakers": len({s.speaker for s in hyp}),
        "peak_rss_mb": 100.0,
        "peak_vram_mb": vram,
    }
    (d / "metrics.jsonl").write_text(json.dumps(row) + "\n")
    return d


def test_perfect_hypothesis_with_other_labels(tmp_path):
    make_dataset(tmp_path / "data", "ru-clean")
    hyp = [Segment(0, 10, "spk1"), Segment(10, 20, "spk0"), Segment(20, 30, "spk1")]
    run = make_run(tmp_path / "runs", "ru-clean", "x", "sherpa-x", "oracle", None, hyp)
    s = score_run(tmp_path / "data", run)
    assert s is not None
    assert s.der == pytest.approx(0.0)
    assert s.spk_exact == 1.0
    assert s.rtf == pytest.approx(0.1)


def test_single_speaker_hypothesis_is_confusion(tmp_path):
    make_dataset(tmp_path / "data", "ru-clean")
    run = make_run(
        tmp_path / "runs", "ru-clean", "x", "sherpa-x", "auto", 0.5, [Segment(0, 30, "spk0")]
    )
    s = score_run(tmp_path / "data", run)
    assert s is not None
    assert s.der_no_collar == pytest.approx(10 / 30)
    assert s.confusion > 0 and s.missed == 0 and s.false_alarm == 0
    assert s.spk_abs_err == 1.0


def test_threshold_choice_and_verdict(tmp_path):
    data, runs = tmp_path / "data", tmp_path / "runs"
    for ds in ("voxconverse", "ru-clean", "ru-call"):
        make_dataset(data, ds)
    good = [Segment(0, 10, "a"), Segment(10, 20, "b"), Segment(20, 30, "a")]
    bad = [Segment(0, 30, "a")]
    make_run(runs, "voxconverse", "s-auto-t0.40", "sherpa-x", "auto", 0.4, bad)
    make_run(runs, "voxconverse", "s-auto-t0.60", "sherpa-x", "auto", 0.6, good)
    for ds in ("ru-clean", "ru-call"):
        make_run(runs, ds, "s-auto-t0.60", "sherpa-x", "auto", 0.6, good)
        make_run(runs, ds, "s-auto-t0.40", "sherpa-x", "auto", 0.4, bad)
        make_run(runs, ds, "pyannote-auto", "pyannote", "auto", None, good, vram=900.0)

    scores = collect(data, runs)
    chosen = choose_thresholds(scores, "voxconverse")
    assert chosen == {"sherpa-x": 0.6}
    text = report(scores, "voxconverse", ["ru-clean", "ru-call"], chosen)
    assert "Рекомендация: **sherpa-onnx**" in text
    # на русских наборах прогон с невыбранным порогом не показывается
    ru_part = text.split("## ru-call")[1].split("## ru-clean")[0]
    assert "t0.40" not in ru_part and "t0.60" in ru_part
    assert "| 900 |" in text
