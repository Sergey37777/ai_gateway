/** Настройки вкладки «Модели» в `localStorage` — удобство одного браузера. */

import { isRecord } from "../api/json";

export interface ModelsSettings {
  /** Желаемое окно контекста, токенов. */
  tokens: number;
  keepWhisper: boolean;
  /** Видеопамять, если карту определить не удалось. */
  manualGb: number;
}

const KEY = "aigw.models.settings";
// 32k хватает на длинный документ и запись встречи — и это нынешнее окно в `models.yaml`
const DEFAULTS: ModelsSettings = { tokens: 32768, keepWhisper: true, manualGb: 16 };

export function readModelsSettings(): ModelsSettings {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "null");
    if (!isRecord(value)) return DEFAULTS;
    const { tokens, keepWhisper, manualGb } = value;
    return {
      tokens: typeof tokens === "number" ? tokens : DEFAULTS.tokens,
      keepWhisper: typeof keepWhisper === "boolean" ? keepWhisper : DEFAULTS.keepWhisper,
      manualGb: typeof manualGb === "number" ? manualGb : DEFAULTS.manualGb,
    };
  } catch {
    return DEFAULTS;
  }
}

export function storeModelsSettings(settings: ModelsSettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // приватный режим — настройки просто не запомнятся
  }
}
