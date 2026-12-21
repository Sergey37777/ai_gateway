"""Реальная разметка sherpa-onnx на CPU (`pytest -m integration`): скачивание моделей, ход,
остановка. Файлы моделей кэшируются в `data/models` репозитория (как у uvicorn на Mac)."""

import threading
from pathlib import Path

import pytest

from ai_gateway.backends.base import (
    DiarizationBackend,
    DiarizationOptions,
    TranscriptionCancelled,
    TranscriptionHooks,
)
from ai_gateway.backends.sherpa import SherpaDiarizationBackend
from ai_gateway.registry import DiarizationSpec

pytestmark = pytest.mark.integration

REPO_ROOT = Path(__file__).resolve().parent.parent
HELLO = REPO_ROOT / "tests" / "fixtures" / "hello.wav"
SPEC = DiarizationSpec(
    name="speakers",
    backend="sherpa-onnx",
    embedding="wespeaker_en_voxceleb_resnet34_LM.onnx",
    ttl=0,
)


@pytest.fixture(scope="module")
def backend() -> SherpaDiarizationBackend:
    instance = SherpaDiarizationBackend(SPEC, REPO_ROOT / "data" / "models")
    instance.load()
    return instance


def test_diarize_hello(backend):
    assert isinstance(backend, DiarizationBackend)
    progress: list[float] = []
    hooks = TranscriptionHooks(on_progress=progress.append, should_stop=lambda: False)
    turns = backend.diarize(HELLO, DiarizationOptions(num_speakers=1), hooks)
    assert turns, "речь в hello.wav должна найтись"
    assert len({t.speaker for t in turns}) == 1  # номер кластера у движка произвольный
    assert all(0.0 <= t.start < t.end <= 10.0 for t in turns)
    assert progress and progress[-1] == pytest.approx(1.0)


def test_diarize_stop(backend):
    stop = threading.Event()
    stop.set()
    hooks = TranscriptionHooks(on_progress=lambda _f: None, should_stop=stop.is_set)
    with pytest.raises(TranscriptionCancelled):
        backend.diarize(HELLO, DiarizationOptions(), hooks)


def test_unload_and_reload_uses_cache(backend):
    backend.unload()
    assert not backend.loaded
    backend.load()
    assert backend.loaded
