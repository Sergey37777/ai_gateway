/** Последний выбор разметки спикеров при загрузке — удобство одного браузера (`localStorage`). */

import { isRecord } from "../api/json";

const KEY = "aigw.transcribe.diarization";

export interface DiarizationChoice {
  enabled: boolean;
  /** `null` — число спикеров определяет сервер. */
  count: number | null;
}

export const DEFAULT_CHOICE: DiarizationChoice = { enabled: false, count: null };

export function readDiarizationChoice(): DiarizationChoice {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return DEFAULT_CHOICE;
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || typeof value["enabled"] !== "boolean") return DEFAULT_CHOICE;
    const count = value["count"];
    return {
      enabled: value["enabled"],
      count: typeof count === "number" && Number.isInteger(count) && count >= 1 ? count : null,
    };
  } catch {
    return DEFAULT_CHOICE;
  }
}

export function storeDiarizationChoice(choice: DiarizationChoice): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(choice));
  } catch {
    // хранилище недоступно — выбор просто не запомнится
  }
}
