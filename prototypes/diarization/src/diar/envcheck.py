"""Проверка окружения контейнера: torch видит GPU, версии пакетов.

    scripts/win-run.sh python -m diar.envcheck
"""

from __future__ import annotations

import os


def main() -> None:
    import sherpa_onnx
    import torch

    print(f"torch {torch.__version__}, CUDA {torch.version.cuda}")
    print(f"GPU доступен: {torch.cuda.is_available()}")
    if torch.cuda.is_available():
        print(f"GPU: {torch.cuda.get_device_name(0)}, архитектуры: {torch.cuda.get_arch_list()}")
        x = torch.randn(2048, 2048, device="cuda")
        print(f"матричное умножение на GPU: {float((x @ x).abs().sum()) > 0}")
        free, total = torch.cuda.mem_get_info()
        print(f"VRAM свободно {free / 2**30:.1f} из {total / 2**30:.1f} ГБ")
    import pyannote.audio

    print(f"pyannote.audio {pyannote.audio.__version__}, sherpa-onnx {sherpa_onnx.__version__}")
    print(f"HF_TOKEN задан: {bool(os.environ.get('HF_TOKEN'))}, CPU: {os.cpu_count()}")


if __name__ == "__main__":
    main()
