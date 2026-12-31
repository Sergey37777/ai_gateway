/**
 * Настройки вопроса к документу или записи: модель и параметры — последние из чата. Облачная модель
 * сама не подставляется, пока есть локальная: документ или расшифровка ушли бы в интернет без ведома.
 */

import { useState } from "react";
import type { ReasoningEffort } from "../api/types";
import { useIsCloud } from "../cloud/label";
import type { ChatSettings } from "./request";
import { parseMaxTokens, parseTemperature } from "./settings";
import { readStoredSettings } from "./storedSettings";

export function questionSettings(
  models: readonly string[],
  isCloud: (name: string) => boolean = () => false,
  /** Модель проекта: её выбрали явно, поэтому годится и облачная (этап 16). */
  preferred: string | null = null,
): ChatSettings {
  const stored = readStoredSettings();
  const local = models.filter((name) => !isCloud(name));
  const allowed = local.length > 0 ? local : models;
  const usual =
    stored !== null && allowed.includes(stored.model) ? stored.model : (allowed[0] ?? "");
  const model = preferred !== null && models.includes(preferred) ? preferred : usual;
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

/** Настройки следующего вопроса: предложенные, пока на экране не выбрали своё. */
export function useQuestionSettings(models: readonly string[], preferred: string | null) {
  const isCloud = useIsCloud();
  const [model, setModel] = useState<string | null>(null);
  // undefined — рассуждения не выбирали: как в чате
  const [effort, setEffort] = useState<ReasoningEffort | null>();
  const settings: ChatSettings = {
    ...questionSettings(models, isCloud, preferred),
    ...(model !== null && models.includes(model) && { model }),
    ...(effort !== undefined && { reasoningEffort: effort }),
  };
  return { settings, setModel, setEffort };
}
