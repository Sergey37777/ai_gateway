import { useState } from "react";
import type { DiarizationState } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { SpeakerCount } from "../transcribe/SpeakerCount";

interface StatusProps {
  diarization: DiarizationState | null;
  onStart: (numSpeakers: number | null) => void;
  onCancel: () => void;
}

/** Ход разметки спикеров с отменой и её ошибка с повтором — на самой странице записи. */
export function DiarizationStatus({ diarization, onStart, onCancel }: StatusProps) {
  if (diarization === null) return null;
  const { status, progress, error } = diarization;
  if (status === "queued" || status === "running") {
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
  if (status !== "failed" || error === null) return null;
  return (
    <ErrorBanner
      message={`Разметка спикеров не удалась: ${error.message}`}
      onRetry={() => {
        onStart(diarization.num_speakers);
      }}
    />
  );
}

interface MenuProps {
  diarization: DiarizationState | null;
  /** Разметка уже есть в результате: её можно сделать заново или убрать. */
  hasSpeakers: boolean;
  onStart: (numSpeakers: number | null) => void;
  onClear: () => void;
}

/** Запуск и снятие разметки — в меню записи. */
export function DiarizationMenu({ diarization, hasSpeakers, onStart, onClear }: MenuProps) {
  const [count, setCount] = useState<number | null>(diarization?.num_speakers ?? null);
  const status = diarization?.status;
  if (status === "queued" || status === "running") return null;
  return (
    <>
      <div className="menu-row">
        <label htmlFor="diarize-count">Спикеров</label>
        <SpeakerCount id="diarize-count" value={count} onChange={setCount} />
      </div>
      <button
        type="button"
        className="menu-item"
        onClick={() => {
          onStart(count);
        }}
      >
        {hasSpeakers ? "Разметить заново" : "Разметить спикеров"}
      </button>
      {hasSpeakers && (
        <button type="button" className="menu-item" onClick={onClear}>
          Убрать разметку
        </button>
      )}
    </>
  );
}
