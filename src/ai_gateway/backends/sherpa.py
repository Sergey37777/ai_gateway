"""SherpaDiarizationBackend — разметка спикеров sherpa-onnx (onnxruntime, CPU, без torch).

Сегментация pyannote-3.0 (ONNX) находит, где говорят и где сменяется голос; модель голосовых
эмбеддингов и кластеризация собирают куски в спикеров. Файлы моделей скачиваются из релизов
k2-fsa/sherpa-onnx при первой загрузке в `<AIGW_DATA_DIR>/models/sherpa-onnx/`. Типы
`sherpa_onnx` и `faster_whisper` (без стабов) наружу не протекают.
"""

import gc
import shutil
import tarfile
import urllib.request
from pathlib import Path
from typing import Any

import av
from faster_whisper import decode_audio
from loguru import logger

from ai_gateway.backends.base import (
    DiarizationOptions,
    SpeakerTurn,
    TranscriptionCancelled,
    TranscriptionHooks,
)
from ai_gateway.errors import GatewayError
from ai_gateway.registry import DiarizationSpec

RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
SEGMENTATION_URL = RELEASES + "/speaker-segmentation-models/{name}.tar.bz2"
# опечатка «recongition» — в настоящем имени релиза
EMBEDDING_URL = RELEASES + "/speaker-recongition-models/{name}"
SAMPLE_RATE = 16_000
TIMEOUT = 60.0


def _download(url: str, dest: Path) -> None:
    """Скачивает во временный файл и переименовывает: недокачанный файл моделью не станет."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    logger.info("Скачивание модели разметки: {}", url)
    request = urllib.request.Request(url, headers={"User-Agent": "model-downloader"})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response, part.open("wb") as out:
        expected = int(response.headers.get("Content-Length", 0))
        shutil.copyfileobj(response, out, length=1 << 20)
    if expected and part.stat().st_size != expected:
        part.unlink(missing_ok=True)
        raise OSError(f"{url}: соединение оборвалось, скачано не целиком")
    part.replace(dest)


def ensure_models(spec: DiarizationSpec, models_dir: Path) -> tuple[Path, Path]:
    """Пути к модели сегментации и эмбеддингов; недостающие файлы скачиваются."""
    root = models_dir / "sherpa-onnx"
    segmentation = root / spec.segmentation / "model.onnx"
    if not segmentation.exists():
        archive = root / f"{spec.segmentation}.tar.bz2"
        _download(SEGMENTATION_URL.format(name=spec.segmentation), archive)
        try:
            with tarfile.open(archive, "r:bz2") as tar:
                tar.extractall(root, filter="data")
        finally:
            archive.unlink(missing_ok=True)
        if not segmentation.exists():
            raise OSError(f"В архиве {spec.segmentation} нет model.onnx")
    embedding = root / spec.embedding
    if not embedding.exists():
        _download(EMBEDDING_URL.format(name=spec.embedding), embedding)
    return segmentation, embedding


class SherpaDiarizationBackend:
    """Модель разметки; файлы и onnx-сессии готовятся в `load()`, не в конструкторе."""

    def __init__(self, spec: DiarizationSpec, models_dir: Path) -> None:
        self._spec = spec
        self._models_dir = models_dir
        # Any: sherpa_onnx без стабов; объекты не покидают модуль
        self._sherpa: Any = None
        self._diarizer: Any = None
        self._segmentation: Path | None = None
        self._embedding: Path | None = None

    @property
    def loaded(self) -> bool:
        return self._diarizer is not None

    def _config(self, num_clusters: int) -> Any:  # noqa: ANN401 — конфиг sherpa_onnx без стабов
        s = self._sherpa
        return s.OfflineSpeakerDiarizationConfig(
            segmentation=s.OfflineSpeakerSegmentationModelConfig(
                pyannote=s.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=str(self._segmentation)
                ),
                num_threads=self._spec.num_threads,
            ),
            embedding=s.SpeakerEmbeddingExtractorConfig(
                model=str(self._embedding), num_threads=self._spec.num_threads
            ),
            clustering=s.FastClusteringConfig(
                num_clusters=num_clusters, threshold=self._spec.threshold
            ),
        )

    def load(self) -> None:
        import sherpa_onnx

        self._sherpa = sherpa_onnx
        self._segmentation, self._embedding = ensure_models(self._spec, self._models_dir)
        config = self._config(-1)
        if not config.validate():
            raise RuntimeError(f"Некорректная конфигурация модели разметки {self._spec.name}")
        self._diarizer = sherpa_onnx.OfflineSpeakerDiarization(config)

    def unload(self) -> None:
        self._diarizer = None
        gc.collect()

    def diarize(
        self,
        audio_path: Path,
        options: DiarizationOptions,
        hooks: TranscriptionHooks | None = None,
    ) -> list[SpeakerTurn]:
        if self._diarizer is None:
            raise RuntimeError("Модель не загружена")
        try:
            samples = decode_audio(str(audio_path), sampling_rate=SAMPLE_RATE)
        except (av.error.FFmpegError, IndexError) as exc:
            raise GatewayError(400, "invalid_audio", "Не удалось декодировать аудио") from exc
        if hooks is not None and hooks.should_stop():
            raise TranscriptionCancelled
        if len(samples) < SAMPLE_RATE // 2:
            return []
        clusters = options.num_speakers if options.num_speakers is not None else -1
        self._diarizer.set_config(self._config(clusters))

        def callback(done: int, total: int) -> int:
            if hooks is None:
                return 0
            if total > 0:
                hooks.on_progress(min(1.0, done / total))
            return 1 if hooks.should_stop() else 0

        result = self._diarizer.process(samples, callback=callback).sort_by_start_time()
        if hooks is not None and hooks.should_stop():
            raise TranscriptionCancelled
        return [
            SpeakerTurn(start=float(r.start), end=float(r.end), speaker=int(r.speaker))
            for r in result
        ]
