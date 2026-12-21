"""Дымовой набор для Mac: диалоги из синтезированных голосов macOS (`say`), без скачивания.

    uv run python -m diar.smoke --out work/data/smoke

Проверяет весь путь (сборка → прогон → оценка) за минуту; качество на нём ничего не говорит.
"""

from __future__ import annotations

import argparse
import random
import subprocess
import tempfile
from collections.abc import Sequence
from pathlib import Path

from diar import audio as au
from diar.build_ru import BASE_RMS_DB, render
from diar.dataset import Item, write_manifest
from diar.dialog import Clip, DialogParams, plan_dialog, reference
from diar.rttm import write_rttm

VOICES = {
    "Milena": [
        "Добрый день, давайте начнём обсуждение.",
        "Я посмотрела отчёт за прошлую неделю.",
        "По-моему, сроки можно немного сдвинуть.",
        "Хорошо, тогда я подготовлю черновик к пятнице.",
        "Есть ещё вопрос по бюджету проекта.",
        "Давайте вернёмся к этому после обеда.",
    ],
    "Daniel": [
        "I think we should look at the numbers first.",
        "That sounds reasonable to me.",
        "Can you send me the latest version of the document?",
        "We tested it on three machines yesterday.",
        "The results were better than expected.",
        "Let me check with the team and come back to you.",
    ],
    "Fred": [
        "Honestly, I am not sure this will work.",
        "We tried something similar last year.",
        "The main problem was the network latency.",
        "Maybe we need a smaller model for this.",
        "I can run the benchmark again tonight.",
        "Okay, I will write it down.",
    ],
}


def synthesize(voice: str, text: str, path: Path) -> au.Audio:
    subprocess.run(
        [
            "say",
            "-v",
            voice,
            "-o",
            str(path),
            "--file-format=WAVE",
            "--data-format=LEI16@16000",
            text,
        ],
        check=True,
    )
    return au.trim_silence(au.load(path))


def main(argv: Sequence[str] | None = None) -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--out", type=Path, default=Path("work/data/smoke"))
    p.add_argument("--seed", type=int, default=1)
    a = p.parse_args(argv)
    rng = random.Random(a.seed)

    pools: dict[str, list[Clip]] = {}
    sounds: dict[str, au.Audio] = {}
    with tempfile.TemporaryDirectory() as tmp:
        for voice, lines in VOICES.items():
            pools[voice] = []
            for n, text in enumerate(lines * 2):  # фразы повторяются — дольше диалог
                key = f"{voice}:{n}"
                sounds[key] = synthesize(voice, text, Path(tmp) / f"{n}.wav")
                pools[voice].append(Clip(voice, key, sounds[key].size / au.SAMPLE_RATE))

    items = []
    for number, voices in enumerate((["Milena", "Daniel"], ["Milena", "Daniel", "Fred"]), 1):
        uri = f"smoke-{len(voices)}spk-{number:02d}"
        placements = plan_dialog({v: pools[v] for v in voices}, DialogParams(60.0), rng)
        mix = au.peak_limit(render(placements, sounds, dict.fromkeys(voices, BASE_RMS_DB)))
        au.save(a.out / "audio" / f"{uri}.wav", mix)
        write_rttm(a.out / "rttm" / f"{uri}.rttm", uri, reference(placements))
        items.append(
            Item(
                uri, f"audio/{uri}.wav", f"rttm/{uri}.rttm", len(voices), mix.size / au.SAMPLE_RATE
            )
        )
    write_manifest(a.out, items)
    print(f"дымовой набор: {a.out}")


if __name__ == "__main__":
    main()
