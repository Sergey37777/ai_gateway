/** Поиск перед ответом: запрос → страницы → запрос к модели по ним (этап 19). */

import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import type { streamChat } from "../../api/chat";
import type { UiModel } from "../../api/types";
import type { searchWeb } from "../../api/web";
import { DEFAULT_WINDOW } from "../../record/context";
import type { ChatSettings } from "../request";
import type { ChatAction, ChatMessage } from "../state";
import { askQueries } from "./query";
import { buildWebRequest, fitPages, webAnswer } from "./request";

export interface LookupJob {
  /** Ответ, для которого ищут. */
  id: number;
  history: readonly ChatMessage[];
  settings: ChatSettings;
  model: UiModel | undefined;
  signal: AbortSignal;
  apply: (action: ChatAction) => void;
}

export function webLookup(stream: typeof streamChat, search: typeof searchWeb) {
  return async (job: LookupJob): Promise<ChatCompletionCreateParamsStreaming> => {
    const { id, history, settings, model, signal, apply } = job;
    const today = new Date();
    apply({ type: "lookup", id, lookup: { step: "query" } });
    const modelId = settings.model;
    const queries = await askQueries({ history, modelId, model, stream, signal, today });
    signal.throwIfAborted();
    apply({ type: "lookup", id, lookup: { step: "search", queries } });
    const answer = await search(queries, signal);
    signal.throwIfAborted();
    const window = model?.context_length ?? DEFAULT_WINDOW;
    const pages = fitPages({ history, settings, pages: answer.pages, window, today });
    apply({ type: "found", id, web: webAnswer(queries, pages, answer.found) });
    return buildWebRequest({ history, settings, pages, window, today });
  };
}
