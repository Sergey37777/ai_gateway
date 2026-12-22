"""Кодирование аудио истории в Opus/WebM (настоящий PyAV, без моделей)."""

from pathlib import Path

import av
import pytest

from ai_gateway.backends.opus import encode_opus

HELLO = Path(__file__).parent / "fixtures" / "hello.wav"


def _duration(path: Path) -> float:
    with av.open(str(path)) as container:
        stream = container.streams.audio[0]
        assert stream.codec_context.name == "opus"
        return float(container.duration or 0) / av.time_base


def test_encode_opus_hello(tmp_path):
    dst = tmp_path / "x.webm"
    size = encode_opus(HELLO, dst)
    assert size == dst.stat().st_size > 0
    assert abs(_duration(dst) - _duration_source()) < 0.1


def _duration_source() -> float:
    with av.open(str(HELLO)) as container:
        return float(container.duration or 0) / av.time_base


def test_encode_opus_rejects_garbage(tmp_path):
    src = tmp_path / "junk.wav"
    src.write_bytes(b"not audio at all" * 100)
    with pytest.raises(Exception):  # noqa: B017 — PyAV бросает свои ошибки декодирования
        encode_opus(src, tmp_path / "x.webm")


def _write_jittery(path: Path, packets: int = 100) -> None:
    """AAC 16 кГц, кадры по 1024 отсчёта, а метки идут с шагом 640/1280 — так пишут
    некоторые регистраторы: соседние кадры «наезжают» друг на друга."""
    steps = (640, 1280, 1280, 640, 1280)  # в среднем 1024
    with av.open(str(path), "w", format="matroska") as container:
        stream = container.add_stream("aac", rate=16_000, layout="mono")
        frame = av.AudioFrame(format="fltp", layout="mono", samples=1024)
        frame.planes[0].update(bytes(frame.planes[0].buffer_size))
        frame.sample_rate = 16_000
        encoded = [p for _ in range(packets) for p in stream.encode(frame)]
        encoded += stream.encode(None)
        samples = 0
        for i, packet in enumerate(encoded):
            assert packet.time_base is not None
            packet.pts = packet.dts = int(samples / 16_000 / packet.time_base)
            samples += steps[i % len(steps)]
            container.mux(packet)


def test_encode_opus_uneven_timestamps(tmp_path):
    src = tmp_path / "jitter.mka"
    _write_jittery(src)
    dst = tmp_path / "x.webm"
    encode_opus(src, dst)
    assert abs(_duration(dst) - 100 * 1024 / 16_000) < 0.2
