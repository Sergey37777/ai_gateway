/** Поиск задач в записях живёт над вкладками: переход на другую его не прерывает (этап 17). */

import { createContext, useContext } from "react";
import type * as actionsApi from "../api/actions";
import type { streamChat } from "../api/chat";
import type { getResult } from "../api/transcriptions";
import type { UiModel } from "../api/types";

export type ActionsDeps = typeof actionsApi & {
  streamChat: typeof streamChat;
  getResult: typeof getResult;
};

export interface ScanJob {
  records: readonly { id: string; title: string }[];
  model: UiModel;
  /** Имена и термины проекта. */
  hint: string;
}

/** Идёт поиск: какая запись из скольких и какая её часть. */
export interface ScanRun {
  ids: readonly string[];
  number: number;
  title: string;
  part: number;
  parts: number;
}

export interface ScanOutcome {
  ids: readonly string[];
  /** Сколько новых предложений. */
  found: number;
  problems: readonly string[];
}

export interface ActionsValue {
  api: ActionsDeps;
  run: ScanRun | null;
  outcome: ScanOutcome | null;
  /** Растёт после каждой просмотренной записи: списки перечитываются. */
  version: number;
  start: (job: ScanJob) => void;
  stop: () => void;
}

export const ActionsContext = createContext<ActionsValue | null>(null);

/** `null` — провайдера нет, список задач не показывается. */
export function useActions(): ActionsValue | null {
  return useContext(ActionsContext);
}
