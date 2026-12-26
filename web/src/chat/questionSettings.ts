/** Настройки вопроса к документу или записи: модель и параметры — последние из чата. */

import type { ChatSettings } from "./request";
import { parseMaxTokens, parseTemperature } from "./settings";
import { readStoredSettings } from "./storedSettings";

export function questionSettings(models: readonly string[]): ChatSettings {
  const stored = readStoredSettings();
  const model = stored !== null && models.includes(stored.model) ? stored.model : (models[0] ?? "");
  return {
    model,
    // системный промпт вопроса — свой, промпт чата не используется
    systemPrompt: "",
    temperature: parseTemperature(stored?.draft.temperature ?? ""),
    maxTokens: parseMaxTokens(stored?.draft.maxTokens ?? ""),
    reasoningEffort:
      stored === null || stored.draft.reasoningEffort === "" ? null : stored.draft.reasoningEffort,
  };
}
