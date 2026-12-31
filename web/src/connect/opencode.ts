/** Конфиг OpenCode для чат-моделей шлюза. */

import type { ReasoningEffort, UiModel } from "../api/types";
import { effortsOf, isSwitch, levelsOf } from "../chat/effort";

/** Меньше этого окна агенту тесно: инструкции и описания инструментов сами занимают ~11k. */
export const AGENT_CONTEXT = 65536;
const DEFAULT_CONTEXT = 16384;
/** OpenCode подставит переменную окружения сам. */
const KEY_FROM_ENV = "{env:AIGW_API_KEY}";

/** Модель, которую предложить первой: локальная с самым большим окном; облачная — только без них. */
export function agentModel(models: readonly UiModel[]): string {
  const local = models.filter((model) => model.cloud !== true);
  let best: UiModel | undefined;
  for (const model of local.length > 0 ? local : models) {
    if ((model.context_length ?? 0) > (best?.context_length ?? -1)) best = model;
  }
  return best?.id ?? "";
}

/** Уровни рассуждений: в OpenCode это варианты модели. Без них выбранный уровень молча теряется. */
function variantsOf(model: UiModel): Record<string, { reasoningEffort: ReasoningEffort }> | null {
  if (levelsOf(model).length === 0) return null;
  const onOff = isSwitch(model);
  return Object.fromEntries(
    effortsOf(model).map((effort) => {
      const name = onOff ? (effort === "none" ? "off" : "on") : effort;
      return [name, { reasoningEffort: effort }] as const;
    }),
  );
}

/**
 * Содержимое `opencode.json` в формате v1 (v2 его тоже читает): все чат-модели, `selected` — основная. Настоящий ключ в текст не
 * попадает: конфиг копируют в проекты и коммитят.
 */
export function opencodeConfig(
  models: readonly UiModel[],
  selected: string,
  origin: string,
  authRequired: boolean,
): string {
  const entries = models.map((model) => {
    const context = model.context_length ?? DEFAULT_CONTEXT;
    // место под ответ OpenCode вычитает из окна, когда решает, пора ли сжимать разговор
    const output = Math.min(8192, Math.floor(context / 4));
    const variants = variantsOf(model);
    return [
      model.id,
      {
        name: model.id,
        tool_call: true,
        limit: { context, output },
        ...(variants !== null && { variants }),
      },
    ] as const;
  });
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: `aigw/${selected}`,
    small_model: `aigw/${selected}`,
    provider: {
      aigw: {
        npm: "@ai-sdk/openai-compatible",
        name: "ai_gateway",
        options: { baseURL: `${origin}/v1`, apiKey: authRequired ? KEY_FROM_ENV : "local" },
        models: Object.fromEntries(entries),
      },
    },
  };
  return JSON.stringify(config, null, 2);
}
