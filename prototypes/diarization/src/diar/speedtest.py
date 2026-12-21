"""Скорость загрузки с источников данных (первые 20 МБ каждого), для выбора зеркала.

scripts/win-run.sh python -m diar.speedtest
"""

from __future__ import annotations

import time
import urllib.request

URLS = {
    "hf-voxconverse": "https://huggingface.co/datasets/diarizers-community/voxconverse/resolve/main/data/dev-00000-of-00005.parquet",
    "kaist-voxconverse": "https://mm.kaist.ac.kr/datasets/voxconverse/data/voxconverse_dev_wav.zip",
    "openslr": "https://www.openslr.org/resources/100/mtedx_ru-en.tgz",
    "openslr-us": "https://us.openslr.org/resources/100/mtedx_ru-en.tgz",
    "openslr-eu": "https://openslr.elda.org/resources/100/mtedx_ru-en.tgz",
}
LIMIT = 20 << 20


def main() -> None:
    for name, url in URLS.items():
        request = urllib.request.Request(
            url, headers={"User-Agent": "diar-prototype", "Range": f"bytes=0-{LIMIT - 1}"}
        )
        started = time.perf_counter()
        got = 0
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                while got < LIMIT and (chunk := response.read(1 << 20)):
                    got += len(chunk)
                    if time.perf_counter() - started > 40:
                        break
        except Exception as e:  # noqa: BLE001 — замер, любая ошибка — просто строка отчёта
            print(f"{name}: ошибка {e}")
            continue
        seconds = time.perf_counter() - started
        print(f"{name}: {got / seconds / 2**20:.2f} МБ/с")


if __name__ == "__main__":
    main()
