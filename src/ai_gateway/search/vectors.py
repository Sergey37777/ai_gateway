"""Упаковка векторов: float32, нормированные — близость равна скалярному произведению."""

from collections.abc import Sequence

import numpy as np


def pack(vector: Sequence[float]) -> bytes:
    values = np.asarray(vector, dtype="<f4")
    norm = float(np.linalg.norm(values))
    return (values / norm if norm > 0 else values).astype("<f4").tobytes()
