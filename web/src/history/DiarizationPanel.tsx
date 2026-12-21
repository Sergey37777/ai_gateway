import { useState } from "react";
import type { DiarizationState } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { SpeakerCount } from "../transcribe/SpeakerCount";

interface Props {
  diarization: DiarizationState | null;
  /** Разметка уже есть в результате — кнопка «Разметить заново» и «Убрать разметку». */
  hasSpeakers: boolean;
  onStart: (numSpeakers: number | null) => void;
  onCancel: () => void;
  onClear: () => void;
}

/** Разметка спикеров готовой записи: ход с отменой, ошибка с повтором, запуск и снятие. */
export function DiarizationPanel({ diarization, hasSpeakers, onStart, onCancel, onClear }: Props) {
  const [count, setCount] = useState<number | null>(diarization?.num_speakers ?? null);
  const status = diarization?.status;

  if (status === "queued" || status === "running") {
    const progress = diarization?.progress ?? null;
    return (
      <section className="diarization" aria-label="Разметка спикеров">
        <div className="progress">
          <p className="progress-label" aria-live="polite">
            {status === "queued"
              ? "Разметка спикеров в очереди"
              : progress === null
                ? "Размечаем спикеров"
                : `Размечаем спикеров — ${String(Math.round(progress * 100))}%`}
          </p>
          <button type="button" className="button-secondary" onClick={onCancel}>
            Отмена
          </button>
        </div>
        {status === "running" && progress !== null && (
          <progress className="diarization-progress" max={1} value={progress} />
        )}
      </section>
    );
  }

  return (
    <section className="diarization" aria-label="Разметка спикеров">
      {status === "failed" && diarization?.error !== null && diarization?.error !== undefined && (
        <ErrorBanner
          message={`Разметка спикеров не удалась: ${diarization.error.message}`}
          onRetry={() => {
            onStart(count);
          }}
        />
      )}
      <div className="row diarization-actions">
        <label className="diarization-count" htmlFor="diarize-count">
          Спикеров
        </label>
        <SpeakerCount id="diarize-count" value={count} onChange={setCount} />
        <button
          type="button"
          className="button-secondary"
          onClick={() => {
            onStart(count);
          }}
        >
          {hasSpeakers ? "Разметить заново" : "Разметить спикеров"}
        </button>
        {hasSpeakers && (
          <button type="button" className="button-secondary button-quiet-danger" onClick={onClear}>
            Убрать разметку
          </button>
        )}
      </div>
    </section>
  );
}
