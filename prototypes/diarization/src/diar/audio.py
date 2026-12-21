"""Звук: чтение в 16 кГц моно, обрезка тишины, громкость, имитация телефонного звонка."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import numpy.typing as npt
import soundfile as sf
from scipy.signal import butter, resample_poly, sosfilt

SAMPLE_RATE = 16_000
Audio = npt.NDArray[np.float32]


def to_mono16k(data: npt.NDArray[np.float64] | npt.NDArray[np.float32], sr: int) -> Audio:
    x = np.asarray(data, dtype=np.float64)
    if x.ndim == 2:
        x = x.mean(axis=1)
    if sr != SAMPLE_RATE:
        g = np.gcd(sr, SAMPLE_RATE)
        x = resample_poly(x, SAMPLE_RATE // g, sr // g)
    return x.astype(np.float32)


def load(path: Path, start: float | None = None, end: float | None = None) -> Audio:
    """Читает файл (или кусок `start`–`end`, сек) как 16 кГц моно float32."""
    info = sf.info(str(path))
    first = int(start * info.samplerate) if start is not None else 0
    last = int(end * info.samplerate) if end is not None else -1
    data, sr = sf.read(
        str(path), start=first, stop=None if last < 0 else last, dtype="float32", always_2d=False
    )
    return to_mono16k(data, sr)


def save(path: Path, audio: Audio) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), audio, SAMPLE_RATE, subtype="PCM_16")


def duration(path: Path) -> float:
    info = sf.info(str(path))
    return info.frames / info.samplerate


def rms(audio: Audio) -> float:
    return float(np.sqrt(np.mean(np.square(audio, dtype=np.float64)))) if audio.size else 0.0


def trim_silence(audio: Audio, threshold_db: float = -35.0, frame: float = 0.02) -> Audio:
    """Срезает тишину по краям: кадры тише `threshold_db` относительно самого громкого кадра."""
    n = int(frame * SAMPLE_RATE)
    if audio.size < n:
        return audio
    frames = audio[: audio.size // n * n].reshape(-1, n)
    energy = np.sqrt(np.mean(np.square(frames, dtype=np.float64), axis=1)) + 1e-12
    if energy.max() < 1e-5:  # тишина целиком
        return audio[:0]
    level = 20 * np.log10(energy / energy.max())
    voiced = np.flatnonzero(level > threshold_db)
    if voiced.size == 0:
        return audio[:0]
    return audio[voiced[0] * n : (voiced[-1] + 1) * n]


def set_rms_db(audio: Audio, target_db: float) -> Audio:
    """Приводит громкость (RMS, дБ относительно полной шкалы) к `target_db`."""
    current = rms(audio)
    if current == 0.0:
        return audio
    gain = 10 ** (target_db / 20) / current
    return (audio * gain).astype(np.float32)


def phone_call(audio: Audio, snr_db: float, rng: np.random.Generator) -> Audio:
    """Имитация звонка: полоса 300–3400 Гц и белый шум с заданным SNR."""
    sos = butter(4, [300, 3400], btype="bandpass", fs=SAMPLE_RATE, output="sos")
    band = sosfilt(sos, audio.astype(np.float64))
    noise = rng.standard_normal(band.size)
    noise *= rms(band.astype(np.float32)) / (10 ** (snr_db / 20)) / (np.std(noise) + 1e-12)
    return peak_limit((band + noise).astype(np.float32))


def peak_limit(audio: Audio, peak: float = 0.99) -> Audio:
    top = float(np.max(np.abs(audio))) if audio.size else 0.0
    if top <= peak:
        return audio
    return (audio * (peak / top)).astype(np.float32)
