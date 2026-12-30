/** Уровни рассуждений: какие есть у модели и какой уйдёт в запрос. */

import { createContext } from "react";
import type { ReasoningEffort, UiModel } from "../api/types";

/** Модели шлюза — чтобы запрос из любого экрана сверился с уровнями своей модели. */
export const ModelList = createContext<readonly UiModel[]>([]);

/** Для моделей, чьи уровни неизвестны: сторонние шлюзы и Ollama, пока она не запущена. */
const COMMON: readonly ReasoningEffort[] = ["none", "low", "medium", "high"];

export function effortsOf(model: UiModel | undefined): readonly ReasoningEffort[] {
  return model?.efforts ?? COMMON;
}

/** Уровни, кроме «выключить». */
export function levelsOf(model: UiModel | undefined): readonly ReasoningEffort[] {
  return effortsOf(model).filter((effort) => effort !== "none");
}

/** Рассуждения только включаются и выключаются: единственный уровень значит «включить». */
export function isSwitch(model: UiModel | undefined): boolean {
  return effortsOf(model).includes("none") && levelsOf(model).length === 1;
}

/** Уровень для запроса; `null` — не отправлять: не задан или модель его не принимает. */
export function effortFor(
  model: UiModel | undefined,
  effort: ReasoningEffort | null,
): ReasoningEffort | null {
  if (effort === null || effortsOf(model).includes(effort)) return effort;
  // выбранный для другой модели уровень у переключателя — просто «включить»
  return effort !== "none" && isSwitch(model) ? (levelsOf(model)[0] ?? null) : null;
}

/** Поменьше рассуждать: выключить, а где нельзя — самый слабый уровень. */
export function quietEffort(model: UiModel): ReasoningEffort | null {
  return effortsOf(model)[0] ?? null;
}
