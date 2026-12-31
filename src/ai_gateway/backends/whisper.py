"""WhisperBackend — типизированная обёртка над faster-whisper.

Типы `faster_whisper` и `av` (без стабов) наружу не протекают: модуль отдаёт только
dataclass'ы из `backends.base`.
"""

import gc
from pathlib import Path
from typing import Any

import av
from faster_whisper import WhisperModel

from ai_gateway.backends.base import (
    Segment,
    TranscriptionCancelled,
    TranscriptionHooks,
    TranscriptionOptions,
    TranscriptionResult,
    Word,
)
from ai_gateway.errors import GatewayError

# temperature=0 в OpenAI означает «повышать температуру, пока не пройдут пороги»;
# у faster-whisper это расписание по умолчанию (повтор сегмента при сбое порогов)
FALLBACK_TEMPERATURES: tuple[float, ...] = (0.0, 0.2, 0.4, 0.6, 0.8, 1.0)


def _segment(raw: Any) -> Segment:  # noqa: ANN401 — у библиотеки нет стабов
    """Сегмент faster-whisper в типах шлюза."""
    return Segment(
        id=int(raw.id),
        start=float(raw.start),
        end=float(raw.end),
        text=str(raw.text),
        avg_logprob=float(raw.avg_logprob),
        compression_ratio=float(raw.compression_ratio),
        no_speech_prob=float(raw.no_speech_prob),
        temperature=float(raw.temperature or 0.0),
        seek=int(raw.seek),
        tokens=[int(t) for t in raw.tokens],
    )


class WhisperBackend:
    """Модель faster-whisper; веса грузятся в `load()`, не в конструкторе."""

    def __init__(
        self,
        model: str,
        *,
        device: str,
        compute_type: str,
        vad_filter: bool = True,
        download_root: str | None = None,
    ) -> None:
        self._model_name = model
        self._device = device
        self._compute_type = compute_type
        self._vad_filter = vad_filter
        self._download_root = download_root
        # Any: faster_whisper без стабов; объект не покидает этот модуль
        self._model: Any = None

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def load(self) -> None:
        self._model = WhisperModel(
            self._model_name,
            device=self._device,
            compute_type=self._compute_type,
            download_root=self._download_root,
        )

    def unload(self) -> None:
        self._model = None
        gc.collect()

    def transcribe(
        self,
        audio_path: Path,
        options: TranscriptionOptions,
        hooks: TranscriptionHooks | None = None,
    ) -> TranscriptionResult:
        if self._model is None:
            raise RuntimeError("Модель не загружена")
        # подсказка и предыдущий текст вместе занимают окно декодера: на ответ не хватает места и
        # теряются куски речи — с подсказкой предыдущий текст отключается (замер этапа 8)
        hint: dict[str, Any] = (
            {"hotwords": options.hotwords, "condition_on_previous_text": False}
            if options.hotwords
            else {}
        )
        try:
            raw_segments, info = self._model.transcribe(
                str(audio_path),
                language=options.language or None,
                initial_prompt=options.prompt or None,
                temperature=options.temperature or FALLBACK_TEMPERATURES,
                word_timestamps=options.word_timestamps,
                vad_filter=self._vad_filter,
                **hint,
            )
            # генератор ленивый: декодирование и инференс идут при итерации — между
            # сегментами сообщаем ход и проверяем запрос остановки
            duration = float(info.duration)
            raw: list[Any] = []
            segments: list[Segment] = []
            for item in raw_segments:
                raw.append(item)
                segments.append(_segment(item))
                if hooks is not None:
                    hooks.on_segment(segments[-1])
                    if duration > 0:
                        hooks.on_progress(min(1.0, segments[-1].end / duration))
                    if hooks.should_stop():
                        raise TranscriptionCancelled
        except (av.error.FFmpegError, IndexError) as exc:
            # IndexError — у файла нет аудиопотока
            raise GatewayError(
                400, "invalid_audio", "Не удалось декодировать аудиофайл", param="file"
            ) from exc

        words: list[Word] | None = None
        if options.word_timestamps:
            words = [
                Word(word=str(w.word), start=float(w.start), end=float(w.end))
                for s in raw
                for w in (s.words or [])
            ]
        return TranscriptionResult(
            text=" ".join(s.text.strip() for s in segments).strip(),
            language=str(info.language),
            duration=float(info.duration),
            segments=segments,
            words=words,
        )
