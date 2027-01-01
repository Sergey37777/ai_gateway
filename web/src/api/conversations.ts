/** Клиент диалогов чата `/api/conversations…` (собственный API шлюза). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";
import { parseHit } from "./search";
import { parseWebSource } from "./web";
import type {
  WebAnswer,
  AnswerSource,
  ApiAssistantMessage,
  ApiChatSettings,
  ApiMessage,
  ApiUsage,
  ApiUserMessage,
  ApiVariants,
  Conversation,
  ConversationItem,
  ConversationMeta,
  ConversationPage,
  DocumentLink,
  ImportedOrigin,
  ReasoningEffort,
  SearchLink,
  TailResult,
  TranscriptionLink,
} from "./types";

const BASE = "/api/conversations";
const EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ReasoningEffort[];
const STATUSES = ["done", "stopped", "error"] as const;

function numberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function stringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** Поле вопроса к документу: нет — `null` (ответ шлюза до этапа 6, фикстуры). */
function optionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function parseSettings(value: unknown): ApiChatSettings | null {
  if (!isRecord(value)) return null;
  const { model, system_prompt: prompt, temperature, max_tokens: maxTokens } = value;
  const effort = EFFORTS.find((e) => e === value["reasoning_effort"]) ?? null;
  if (value["reasoning_effort"] !== null && effort === null) return null;
  if (
    typeof model !== "string" ||
    typeof prompt !== "string" ||
    !numberOrNull(temperature) ||
    !numberOrNull(maxTokens)
  ) {
    return null;
  }
  return {
    model,
    system_prompt: prompt,
    temperature,
    max_tokens: maxTokens,
    reasoning_effort: effort,
    ...(value["web_search"] === true && { web_search: true }),
  };
}

function parseUsage(value: unknown): ApiUsage | null | undefined {
  if (value === null) return null;
  if (
    isRecord(value) &&
    typeof value["prompt_tokens"] === "number" &&
    typeof value["completion_tokens"] === "number"
  ) {
    return { prompt_tokens: value["prompt_tokens"], completion_tokens: value["completion_tokens"] };
  }
  return undefined;
}

function parseUser(value: Record<string, unknown>): ApiUserMessage | null {
  const { text, images } = value;
  if (typeof text !== "string" || !Array.isArray(images)) return null;
  const parsed: ApiUserMessage["images"] = [];
  for (const image of images) {
    if (!isRecord(image)) return null;
    const { name, data_url: dataUrl } = image;
    if (typeof name !== "string" || typeof dataUrl !== "string") return null;
    parsed.push({ name, data_url: dataUrl });
  }
  return { role: "user", text, images: parsed };
}

/** Источники ответа; битые — как будто их нет: сам ответ важнее. */
function parseWeb(value: unknown): WebAnswer | null {
  if (!isRecord(value) || !Array.isArray(value["queries"]) || !Array.isArray(value["sources"])) {
    return null;
  }
  const queries = value["queries"].filter((query) => typeof query === "string");
  const sources = value["sources"].map(parseWebSource);
  const known = sources.filter((source) => source !== null);
  if (known.length === 0 || known.length < sources.length) return null;
  const { found } = value;
  return { queries, sources: known, ...(typeof found === "number" && { found }) };
}

function parseAssistant(value: Record<string, unknown>): ApiAssistantMessage | null {
  const { text, reasoning, error, model } = value;
  const status = STATUSES.find((s) => s === value["status"]);
  const usage = parseUsage(value["usage"]);
  if (
    typeof text !== "string" ||
    typeof reasoning !== "string" ||
    status === undefined ||
    !stringOrNull(error) ||
    !stringOrNull(model) ||
    usage === undefined
  ) {
    return null;
  }
  const web = parseWeb(value["web"]);
  return {
    role: "assistant",
    text,
    reasoning,
    status,
    error,
    usage,
    model,
    ...(web !== null && { web }),
  };
}

/** `undefined` — вариантов нет, `null` — ответ не разобрать: молча потерять их нельзя. */
function parseVariants(value: unknown): ApiVariants | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || typeof value["index"] !== "number" || !Array.isArray(value["others"])) {
    return null;
  }
  const others: ApiMessage[][] = [];
  for (const tail of value["others"]) {
    const messages = Array.isArray(tail) ? tail.map(parseMessage) : [];
    const known = messages.filter((m) => m !== null);
    if (known.length === 0 || known.length < messages.length) return null;
    others.push(known);
  }
  return { index: value["index"], others };
}

export function parseMessage(value: unknown): ApiMessage | null {
  if (!isRecord(value)) return null;
  const { role } = value;
  const message =
    role === "user" ? parseUser(value) : role === "assistant" ? parseAssistant(value) : null;
  const variants = parseVariants(value["variants"]);
  if (message === null || variants === null) return null;
  return variants === undefined ? message : { ...message, variants };
}

export function parseMeta(value: unknown): ConversationMeta | null {
  if (!isRecord(value)) return null;
  const {
    id,
    title,
    revision,
    message_count: count,
    created_at: created,
    updated_at: updated,
  } = value;
  const settings = parseSettings(value["settings"]);
  const documentId = optionalString(value["document_id"]);
  const quote = optionalString(value["quote"]);
  const context = optionalString(value["context"]);
  if (documentId === undefined || quote === undefined || context === undefined) return null;
  if (
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof revision !== "number" ||
    typeof count !== "number" ||
    typeof created !== "string" ||
    typeof updated !== "string" ||
    settings === null
  ) {
    return null;
  }
  return {
    id,
    title,
    settings,
    revision,
    message_count: count,
    created_at: created,
    updated_at: updated,
    document_id: documentId,
    quote,
    context,
  };
}

function parseSources(value: unknown): AnswerSource[] | null | undefined {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return undefined;
  const sources: AnswerSource[] = [];
  // номера в ответе — позиции источников: пропускать непонятный нельзя
  for (const item of value) {
    const hit = parseHit(item);
    if (hit === null || !isRecord(item)) return undefined;
    sources.push({ ...hit, deleted: item["deleted"] === true });
  }
  return sources;
}

export function parseConversation(value: unknown): Conversation | null {
  const meta = parseMeta(value);
  if (meta === null || !isRecord(value) || !Array.isArray(value["messages"])) return null;
  const messages: ApiMessage[] = [];
  for (const item of value["messages"]) {
    const message = parseMessage(item);
    if (message === null) return null;
    messages.push(message);
  }
  const sources = parseSources(value["sources"]);
  if (sources === undefined) return null;
  return { ...meta, messages, ...(sources !== null && { sources }) };
}

export function parseItem(value: unknown): ConversationItem | null {
  if (!isRecord(value)) return null;
  const {
    id,
    title,
    model,
    message_count: count,
    created_at: created,
    updated_at: updated,
  } = value;
  if (
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof model !== "string" ||
    typeof count !== "number" ||
    typeof created !== "string" ||
    typeof updated !== "string"
  ) {
    return null;
  }
  const documentId = optionalString(value["document_id"]);
  const quote = optionalString(value["quote"]);
  if (documentId === undefined || quote === undefined) return null;
  const item: ConversationItem = {
    id,
    title,
    model,
    message_count: count,
    created_at: created,
    updated_at: updated,
    document_id: documentId,
    quote,
  };
  if (typeof value["snippet"] === "string") item.snippet = value["snippet"];
  return item;
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

async function json(url: string, init?: RequestInit): Promise<unknown> {
  return JSON.parse(await (await request(url, init)).text());
}

function path(id: string): string {
  return `${BASE}/${encodeURIComponent(id)}`;
}

/** Без `document` и `transcription` — обычные диалоги; с ними — вопросы документа или записи. */
export async function listConversations(
  params: {
    q?: string;
    before?: string;
    document?: string;
    transcription?: string;
    /** Ответы по архиву. */
    search?: boolean;
  },
  signal?: AbortSignal,
): Promise<ConversationPage> {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q !== "") query.set("q", params.q);
  if (params.before !== undefined) query.set("before", params.before);
  if (params.document !== undefined) query.set("document", params.document);
  if (params.transcription !== undefined) query.set("transcription", params.transcription);
  if (params.search === true) query.set("search", "true");
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const data = await json(`${BASE}${suffix}`, signal ? { signal } : {});
  if (!isRecord(data) || !Array.isArray(data["data"])) throw invalid();
  const next = data["next"];
  return {
    data: data["data"].map(parseItem).filter((item): item is ConversationItem => item !== null),
    next: typeof next === "string" ? next : null,
  };
}

export async function getConversation(id: string, signal?: AbortSignal): Promise<Conversation> {
  const conversation = parseConversation(await json(path(id), signal ? { signal } : {}));
  if (conversation === null) throw invalid();
  return conversation;
}

export async function createConversation(body: {
  title: string;
  settings: ApiChatSettings;
  messages: ApiMessage[];
  document?: DocumentLink;
  transcription?: TranscriptionLink;
  search?: SearchLink;
  /** Импортированный диалог (этап 6.3): повтор `source + id` — 409 `conversation_exists`. */
  imported?: ImportedOrigin;
}): Promise<Conversation> {
  const conversation = parseConversation(await json(BASE, jsonInit("POST", body)));
  if (conversation === null) throw invalid();
  return conversation;
}

export async function patchConversation(
  id: string,
  body: { title?: string; settings?: ApiChatSettings },
): Promise<ConversationMeta> {
  const meta = parseMeta(await json(path(id), jsonInit("PATCH", body)));
  if (meta === null) throw invalid();
  return meta;
}

/** Замена сообщений с позиции `from`; `revision` — последний известный (иначе 409). */
export async function replaceTail(
  id: string,
  from: number,
  body: { revision: number; messages: ApiMessage[] },
): Promise<TailResult> {
  const data = await json(`${path(id)}/messages?from=${String(from)}`, jsonInit("PUT", body));
  if (
    !isRecord(data) ||
    typeof data["revision"] !== "number" ||
    typeof data["updated_at"] !== "string" ||
    typeof data["message_count"] !== "number"
  ) {
    throw invalid();
  }
  return {
    revision: data["revision"],
    updated_at: data["updated_at"],
    message_count: data["message_count"],
  };
}

export async function deleteConversation(id: string): Promise<void> {
  await request(path(id), { method: "DELETE" });
}
