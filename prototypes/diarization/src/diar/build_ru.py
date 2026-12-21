"""Сборка синтетических русских диалогов из mTEDx ru с точной эталонной разметкой.

    uv run python -m diar.build_ru --mtedx work/raw/mtedx --out work/data

Создаёт два набора с одинаковыми диалогами: `ru-clean` (как есть) и `ru-call` (полоса звонка
+ шум). В каждом — `audio/*.wav`, `rttm/*.rttm`, `manifest.jsonl`, а также `talks.json`
(какие выступления пошли в какой диалог).
"""

from __future__ import annotations

import argparse
import json
import random
import sys
from collections.abc import Sequence
from pathlib import Path

import numpy as np

from diar import audio as au
from diar.dataset import Item, write_manifest
from diar.dialog import Clip, DialogParams, Placement, plan_dialog, reference
from diar.mtedx import Talk, find_talks, middle_segments
from diar.rttm import write_rttm

BASE_RMS_DB = -23.0


def talk_pool(talk: Talk, offset_fraction: float) -> tuple[list[Clip], dict[str, au.Audio]]:
    """Фрагменты выступления (тишина по краям срезана) начиная с доли `offset_fraction`."""
    segs = middle_segments(talk.segments)
    first = int(len(segs) * offset_fraction)
    full = au.load(talk.audio)
    clips: list[Clip] = []
    sounds: dict[str, au.Audio] = {}
    for idx, (start, end) in enumerate(segs[first:], start=first):
        piece = au.trim_silence(full[int(start * au.SAMPLE_RATE) : int(end * au.SAMPLE_RATE)])
        if piece.size < 0.8 * au.SAMPLE_RATE:
            continue
        key = f"{talk.talk_id}:{idx}"
        clips.append(Clip(talk.talk_id, key, piece.size / au.SAMPLE_RATE))
        sounds[key] = piece
    return clips, sounds


def render(
    placements: Sequence[Placement], sounds: dict[str, au.Audio], gains_db: dict[str, float]
) -> au.Audio:
    length = int(max(p.end for p in placements) * au.SAMPLE_RATE) + 1
    mix = np.zeros(length, dtype=np.float32)
    for p in placements:
        clip = au.set_rms_db(sounds[p.clip.key], gains_db[p.clip.speaker])
        at = int(round(p.start * au.SAMPLE_RATE))
        mix[at : at + clip.size] += clip[: length - at]
    return mix


def speech_seconds(talk: Talk) -> float:
    return sum(e - s for s, e in middle_segments(talk.segments))


def pick_talks(eligible: list[Talk], counts: Sequence[int], rng: random.Random) -> list[list[Talk]]:
    """Выступления для диалогов: внутри диалога без повторов, между диалогами — по кругу,
    чтобы задействовать как можно больше разных дикторов."""
    order = eligible[:]
    rng.shuffle(order)
    pos = 0
    result: list[list[Talk]] = []
    for n in counts:
        chosen: list[Talk] = []
        while len(chosen) < n:
            if pos == len(order):
                rng.shuffle(order)
                pos = 0
            talk = order[pos]
            pos += 1
            if talk not in chosen:
                chosen.append(talk)
        result.append(chosen)
    return result


def build(
    mtedx: Path,
    out: Path,
    seed: int,
    per_count: int,
    params: DialogParams,
    snr_db: float,
    min_talk_speech: float,
) -> list[str]:
    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)
    talks = find_talks(mtedx)
    eligible = [t for t in talks if speech_seconds(t) >= min_talk_speech]
    if len(eligible) < 4:
        raise SystemExit(f"мало выступлений с речью ≥ {min_talk_speech:.0f} с: {len(eligible)}")
    if len(eligible) < 20:
        print(f"внимание: подходящих выступлений {len(eligible)} (< 20)", file=sys.stderr)

    counts = [n for n in (2, 3, 4) for _ in range(per_count)]
    clean_items: list[Item] = []
    call_items: list[Item] = []
    talks_used: dict[str, list[str]] = {}
    for number, chosen in enumerate(pick_talks(eligible, counts, rng), start=1):
        n = len(chosen)
        uri = f"ru-{n}spk-{number:02d}"
        pools: dict[str, list[Clip]] = {}
        sounds: dict[str, au.Audio] = {}
        for talk in chosen:
            clips, talk_sounds = talk_pool(talk, offset_fraction=rng.uniform(0.0, 0.3))
            pools[talk.talk_id] = clips
            sounds.update(talk_sounds)
        placements = plan_dialog(pools, params, rng)
        gains = {t.talk_id: BASE_RMS_DB + rng.uniform(-3.0, 3.0) for t in chosen}
        mix = render(placements, sounds, gains)
        ref = reference(placements)
        speakers = len({s.speaker for s in ref})
        dur = mix.size / au.SAMPLE_RATE

        for name, signal, items in (
            ("ru-clean", au.peak_limit(mix), clean_items),
            ("ru-call", au.phone_call(mix, snr_db, np_rng), call_items),
        ):
            root = out / name
            au.save(root / "audio" / f"{uri}.wav", signal)
            write_rttm(root / "rttm" / f"{uri}.rttm", uri, ref)
            items.append(Item(uri, f"audio/{uri}.wav", f"rttm/{uri}.rttm", speakers, dur))
        talks_used[uri] = [t.talk_id for t in chosen]
        print(f"{uri}: {dur / 60:.1f} мин, дикторы {', '.join(talks_used[uri])}", file=sys.stderr)

    for name, items in (("ru-clean", clean_items), ("ru-call", call_items)):
        write_manifest(out / name, items)
        (out / name / "talks.json").write_text(
            json.dumps(talks_used, ensure_ascii=False, indent=1), encoding="utf-8"
        )
    return list(talks_used)


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--mtedx", type=Path, required=True, help="каталог распакованного mTEDx ru")
    p.add_argument("--out", type=Path, required=True, help="куда положить наборы ru-clean/ru-call")
    p.add_argument("--seed", type=int, default=2026)
    p.add_argument("--per-count", type=int, default=4, help="диалогов на каждое число дикторов")
    p.add_argument("--duration", type=float, default=480.0, help="длина диалога, сек")
    p.add_argument("--snr", type=float, default=20.0, help="SNR шума версии «звонок», дБ")
    p.add_argument(
        "--min-talk-speech",
        type=float,
        default=300.0,
        help="минимум речи в середине выступления, сек",
    )
    a = p.parse_args(argv)
    build(
        a.mtedx,
        a.out,
        a.seed,
        a.per_count,
        DialogParams(target_duration=a.duration),
        a.snr,
        a.min_talk_speech,
    )


if __name__ == "__main__":
    main()
