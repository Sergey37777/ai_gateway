/** Состояние чата: сообщения, текущий стрим, правка и перегенерация. Сохранение — `persist.ts`. */

import type { WebAnswer } from "../api/types";

export interface ImageAttachment {
  name: string;
  dataUrl: string;
}

export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
}

export interface UserMessage {
  id: number;
  role: "user";
  text: string;
  images: ImageAttachment[];
}

export interface AssistantMessage {
  id: number;
  role: "assistant";
  content: string;
  reasoning: string;
  status: "streaming" | "done" | "stopped" | "error";
  usage: Usage | null;
  error: string | null;
  /** Какая модель ответила; `null` — пока ответ стримится. */
  model: string | null;
  /** Ответ по интернету (этап 19): что искали и нашли. */
  web?: WebAnswer;
  /** Идёт поиск; у готового ответа — нет. */
  lookup?: Lookup;
}

/** Шаг поиска до ответа: модель составляет запрос, портал ищет. */
export type Lookup = { step: "query" } | { step: "search"; queries: string[] };

export type ChatMessage = UserMessage | AssistantMessage;

export interface ChatState {
  messages: ChatMessage[];
  nextId: number;
  /** id ответа, который сейчас стримится. */
  streamingId: number | null;
  /** id ответа, для которого компонент должен начать запрос (сбрасывается `started`). */
  pending: number | null;
}

export type ChatAction =
  | { type: "send"; text: string; images: ImageAttachment[] }
  | { type: "started"; id: number }
  | { type: "delta"; id: number; content?: string; reasoning?: string }
  | { type: "usage"; id: number; usage: Usage }
  | { type: "lookup"; id: number; lookup: Lookup }
  | { type: "found"; id: number; web: WebAnswer }
  | { type: "finish"; id: number; model?: string }
  | { type: "fail"; id: number; message: string; model?: string }
  | { type: "stop"; id: number; model?: string }
  | { type: "edit"; id: number; text: string }
  | { type: "regenerate" }
  | { type: "clear" }
  /** Открыт сохранённый диалог: сообщения заменяются (id выдаются заново). */
  | { type: "load"; messages: ChatMessage[] };

export const initialChatState: ChatState = {
  messages: [],
  nextId: 0,
  streamingId: null,
  pending: null,
};

function withNewAnswer(state: ChatState, messages: ChatMessage[]): ChatState {
  const id = state.nextId;
  const answer: AssistantMessage = {
    id,
    role: "assistant",
    content: "",
    reasoning: "",
    status: "streaming",
    usage: null,
    error: null,
    model: null,
  };
  return { messages: [...messages, answer], nextId: id + 1, streamingId: id, pending: id };
}

function updateAnswer(
  state: ChatState,
  id: number,
  update: (message: AssistantMessage) => AssistantMessage,
  finished: boolean,
): ChatState {
  // события не текущего стрима (после stop/clear/regenerate) — запоздавшие, игнорируем
  if (id !== state.streamingId) return state;
  const change = (message: AssistantMessage): AssistantMessage => {
    const { lookup, ...settled } = update(message);
    return finished || lookup === undefined ? settled : { ...settled, lookup };
  };
  return {
    ...state,
    messages: state.messages.map((m) => (m.id === id && m.role === "assistant" ? change(m) : m)),
    ...(finished && { streamingId: null, pending: null }),
  };
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "send": {
      if (state.streamingId !== null) return state;
      const question: UserMessage = {
        id: state.nextId,
        role: "user",
        text: action.text,
        images: action.images,
      };
      return withNewAnswer({ ...state, nextId: state.nextId + 1 }, [...state.messages, question]);
    }
    case "started":
      return action.id === state.pending ? { ...state, pending: null } : state;
    case "delta":
      return updateAnswer(
        state,
        action.id,
        (m) => ({
          ...m,
          content: m.content + (action.content ?? ""),
          reasoning: m.reasoning + (action.reasoning ?? ""),
        }),
        false,
      );
    case "usage":
      return updateAnswer(state, action.id, (m) => ({ ...m, usage: action.usage }), false);
    case "lookup":
      return updateAnswer(state, action.id, (m) => ({ ...m, lookup: action.lookup }), false);
    case "found":
      return updateAnswer(
        state,
        action.id,
        ({ lookup: _done, ...m }) => ({ ...m, web: action.web }),
        false,
      );
    case "finish":
      return updateAnswer(
        state,
        action.id,
        (m) => ({ ...m, status: "done", model: action.model ?? m.model }),
        true,
      );
    case "fail":
      return updateAnswer(
        state,
        action.id,
        (m) => ({ ...m, status: "error", error: action.message, model: action.model ?? m.model }),
        true,
      );
    case "stop":
      return updateAnswer(
        state,
        action.id,
        (m) => ({ ...m, status: "stopped", model: action.model ?? m.model }),
        true,
      );
    case "edit": {
      if (state.streamingId !== null) return state;
      const index = state.messages.findIndex((m) => m.id === action.id && m.role === "user");
      const original = state.messages[index];
      if (original?.role !== "user") return state;
      const edited: UserMessage = { ...original, text: action.text };
      return withNewAnswer(state, [...state.messages.slice(0, index), edited]);
    }
    case "regenerate": {
      if (state.streamingId !== null) return state;
      const lastMessage = state.messages.at(-1);
      if (lastMessage?.role !== "assistant") return state;
      return withNewAnswer(state, state.messages.slice(0, -1));
    }
    case "clear":
      // nextId сохраняется: id не повторяются, запоздавшие события старого диалога не совпадут
      return { ...initialChatState, nextId: state.nextId };
    case "load": {
      // новые id: запоздавшие события прежнего диалога не совпадут ни с одним сообщением
      const messages = action.messages.map((m, i) => ({ ...m, id: state.nextId + i }));
      return {
        messages,
        nextId: state.nextId + messages.length,
        streamingId: null,
        pending: null,
      };
    }
  }
}

/** Сообщения до ответа `assistantId` — история для запроса. */
export function historyBefore(state: ChatState, assistantId: number): ChatMessage[] {
  const index = state.messages.findIndex((m) => m.id === assistantId);
  return index < 0 ? state.messages : state.messages.slice(0, index);
}
