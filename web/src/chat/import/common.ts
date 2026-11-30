/**
 * Импорт диалогов (этап 6.3): общий результат разборщиков форматов и нормализация сообщений —
 * склейка подряд идущих ролей (шаблоны Ollama требуют чередования), выброс пустых, даты.
 */

import type { ApiAssistantMessage, ApiMessage, ApiUserMessage } from "../../api/types";

export type ImportSource = "chatgpt" | "claude";

export const SOURCE_LABELS: Record<ImportSource, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
};

export interface ImportedConversation {
  source: ImportSource;
  /** Исходный id диалога: пара `source + id` уникальна на сервере. */
  id: string;
  title: string;
  /** ISO-8601 с часовым поясом. */
  createdAt: string;
  updatedAt: string;
  messages: ApiMessage[];
}

/** Итог разборщика: ошибка в одном диалоге не роняет остальные. */
export interface Parsed {
  conversations: ImportedConversation[];
  /** Диалоги, в которых не осталось сообщений. */
  empty: number;
  errors: string[];
}

/** Сообщение до нормализации. */
export interface Draft {
  role: "user" | "assistant";
  text: string;
  reasoning: string;
  model: string | null;
}

export interface FinishInput {
  source: ImportSource;
  id: string;
  title: string;
  created: Date | null;
  updated: Date | null;
  drafts: Draft[];
}

const MAX_TITLE = 200;
const UNTITLED = "Без названия";

/** Служебные маркеры цитат ChatGPT (`\ue200cite\ue202…\ue201`, `【4:0†source】`), NUL, края. */
export function cleanText(text: string): string {
  return text
    .replace(/\ue200[^\ue201]*\ue201/g, "")
    .replace(/【[^】]*†[^】]*】/g, "")
    .replace(/[\ue200-\ue2ff]/g, "")
    .replaceAll("\u0000", "")
    .trim();
}

/** Текст вложения: заголовок и содержимое в ограде длиннее любой серии обратных кавычек. */
export function fenced(name: string, content: string): string {
  const longest = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `**Вложение: ${name}**\n\n${fence}\n${content}\n${fence}`;
}

/** Дата из секунд Unix или строки ISO; битое значение — `null`. */
export function toDate(value: unknown): Date | null {
  let date: Date;
  if (typeof value === "number" && Number.isFinite(value)) date = new Date(value * 1000);
  else if (typeof value === "string" && value !== "") date = new Date(value);
  else return null;
  return Number.isNaN(date.getTime()) ? null : date;
}

function join(first: string, second: string): string {
  if (first === "") return second;
  return second === "" ? first : `${first}\n\n${second}`;
}

/** Подряд идущие сообщения одной роли — одно. */
function merge(drafts: Draft[]): Draft[] {
  const merged: Draft[] = [];
  for (const draft of drafts) {
    const last = merged.at(-1);
    if (last?.role !== draft.role) {
      merged.push({ ...draft });
      continue;
    }
    last.text = join(last.text, draft.text);
    last.reasoning = join(last.reasoning, draft.reasoning);
    last.model = draft.model ?? last.model;
  }
  return merged;
}

function toMessage(draft: Draft): ApiMessage {
  if (draft.role === "user") {
    const user: ApiUserMessage = { role: "user", text: draft.text, images: [] };
    return user;
  }
  const answer: ApiAssistantMessage = {
    role: "assistant",
    text: draft.text,
    reasoning: draft.reasoning,
    status: "done",
    error: null,
    usage: null,
    model: draft.model,
  };
  return answer;
}

function title(value: string): string {
  const trimmed = value.replaceAll("\u0000", "").trim();
  // по кодовым точкам, как считает сервер: суррогатная пара не разрезается
  return trimmed === "" ? UNTITLED : Array.from(trimmed).slice(0, MAX_TITLE).join("").trim();
}

/** Нормализованный диалог; не осталось сообщений — `null`. */
export function finish(input: FinishInput, now: Date): ImportedConversation | null {
  const cleaned = input.drafts.map((draft) => ({
    ...draft,
    // NUL PostgreSQL не хранит: сервер отклонил бы диалог целиком
    text: draft.text.replaceAll("\u0000", "").trim(),
    reasoning: draft.reasoning.replaceAll("\u0000", "").trim(),
  }));
  // сначала склейка (рассуждения + текст ответа), потом выброс пустых и снова склейка соседей
  const messages = merge(merge(cleaned).filter((draft) => draft.text !== "")).map(toMessage);
  if (messages.length === 0) return null;
  const created = input.created ?? input.updated ?? now;
  const updated = input.updated ?? created;
  return {
    source: input.source,
    id: input.id,
    title: title(input.title),
    createdAt: created.toISOString(),
    updatedAt: (updated < created ? created : updated).toISOString(),
    messages,
  };
}
