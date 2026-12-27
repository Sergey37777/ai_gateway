/**
 * Настройки вопроса к документу или записи: модель и параметры — последние из чата. Облачная модель
 * сама не подставляется, пока есть локальная: документ или расшифровка ушли бы в интернет без ведома.
 */

import type { ChatSettings } from "./request";
import { parseMaxTokens, parseTemperature } from "./settings";
import { readStoredSettings } from "./storedSettings";

export function questionSettings(
  models: readonly string[],
  isCloud: (name: string) => boolean = () => false,
): ChatSettings {
  const stored = readStoredSettings();
  const local = models.filter((name) => !isCloud(name));
  const allowed = local.length > 0 ? local : models;
  const model =
    stored !== null && allowed.includes(stored.model) ? stored.model : (allowed[0] ?? "");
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
