import random

import pytest

from diar.dialog import Clip, DialogParams, max_concurrent, plan_dialog, reference


def make_pools(n_speakers, n_clips=200, seed=0):
    rng = random.Random(seed)
    return {
        f"S{i}": [Clip(f"S{i}", f"S{i}-{j}", rng.uniform(1.0, 12.0)) for j in range(n_clips)]
        for i in range(n_speakers)
    }


@pytest.mark.parametrize("n", [2, 3, 4])
def test_dialog_properties(n):
    params = DialogParams(target_duration=300.0, overlap_prob=0.3)
    placements = plan_dialog(make_pools(n), params, random.Random(1))

    end = max(p.end for p in placements)
    assert 300.0 <= end < 300.0 + 3 * 12.0 + 3 * params.inner_gap + 1.0

    # каждый диктор участвует; соседние ходы — разные дикторы
    turns: dict[int, str] = {}
    for p in placements:
        assert turns.setdefault(p.turn, p.clip.speaker) == p.clip.speaker
    speakers = [turns[t] for t in sorted(turns)]
    assert set(speakers) == {f"S{i}" for i in range(n)}
    assert all(a != b for a, b in zip(speakers, speakers[1:], strict=False))

    # фрагменты не повторяются и идут по порядку
    keys = [p.clip.key for p in placements]
    assert len(keys) == len(set(keys))
    for s in range(n):
        idx = [int(k.split("-")[1]) for k in keys if k.startswith(f"S{s}-")]
        assert idx == list(range(len(idx)))

    ref = reference(placements)
    assert max_concurrent(ref) == 2  # наложения есть, но не больше двух голосов
    assert sum(1 for p in placements if p.turn > 0) > 0


def test_no_overlap_when_disabled():
    params = DialogParams(target_duration=200.0, overlap_prob=0.0)
    ref = reference(plan_dialog(make_pools(3), params, random.Random(2)))
    assert max_concurrent(ref) == 1


def test_deterministic_by_seed():
    params = DialogParams(target_duration=120.0)
    a = plan_dialog(make_pools(3), params, random.Random(7))
    b = plan_dialog(make_pools(3), params, random.Random(7))
    c = plan_dialog(make_pools(3), params, random.Random(8))
    assert a == b
    assert a != c


def test_stops_when_clips_run_out():
    pools = make_pools(2, n_clips=3)
    placements = plan_dialog(pools, DialogParams(target_duration=10_000.0), random.Random(0))
    assert len(placements) == 6


def test_reference_merges_turn_clips():
    pools = make_pools(2)
    params = DialogParams(target_duration=100.0, overlap_prob=0.0, clips_per_turn=(3, 3))
    placements = plan_dialog(pools, params, random.Random(3))
    ref = reference(placements)
    assert len(ref) == len({p.turn for p in placements})


def test_requires_two_speakers():
    with pytest.raises(ValueError):
        plan_dialog(make_pools(1), DialogParams(), random.Random(0))
