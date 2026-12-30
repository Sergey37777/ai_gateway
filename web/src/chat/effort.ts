/** Уровни рассуждений: какие есть у модели и какой уйдёт в запрос. */

import { createContext } from "react";
import type { ReasoningEffort, UiModel } from "../api/types";

/** Модели шлюза — чтобы запрос из любого экрана сверился с уровнями своей модели. */
export const ModelList = createContext<readonly UiModel[]>([]);

/** Локальные модели и сторонние шлюзы своих уровней не сообщают. */
const COMMON: readonly ReasoningEffort[] = ["none", "low", "medium", "high"];

export function effortsOf(model: UiModel | undefined): readonly ReasoningEffort[] {
  return model?.efforts ?? COMMON;
}

/** Уровень для запроса; `null` — не отправлять: не задан или модель его не принимает. */
export function effortFor(
  model: UiModel | undefined,
  effort: ReasoningEffort | null,
): ReasoningEffort | null {
  return effort !== null && effortsOf(model).includes(effort) ? effort : null;
}

/** Поменьше рассуждать: выключить, а где нельзя — самый слабый уровень. */
export function quietEffort(model: UiModel): ReasoningEffort | null {
  return effortsOf(model)[0] ?? null;
}
