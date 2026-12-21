"""Бэкенды моделей и фабрика по полю `backend` спецификации из реестра."""

from ai_gateway.backends.base import LoadableBackend
from ai_gateway.registry import DiarizationSpec, ManagedSpec, WhisperSpec


def _whisper(spec: WhisperSpec, device: str, compute_type: str) -> LoadableBackend:
    # импорт внутри: faster-whisper тянет тяжёлые нативные библиотеки
    from ai_gateway.backends.whisper import WhisperBackend

    backend: LoadableBackend = WhisperBackend(
        spec.model, device=device, compute_type=compute_type, vad_filter=spec.vad_filter
    )
    return backend


def _sherpa(spec: DiarizationSpec, models_dir: str) -> LoadableBackend:
    from pathlib import Path

    from ai_gateway.backends.sherpa import SherpaDiarizationBackend

    backend: LoadableBackend = SherpaDiarizationBackend(spec, Path(models_dir))
    return backend


def build_backend(
    spec: ManagedSpec, *, device: str, compute_type: str, models_dir: str = "data/models"
) -> LoadableBackend:
    """Создаёт (не загружая веса) бэкенд для модели из реестра."""
    if isinstance(spec, WhisperSpec):
        return _whisper(spec, device, compute_type)
    return _sherpa(spec, models_dir)
