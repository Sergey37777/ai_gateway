/** Маршрут UI в хэше адреса: вкладка, открытая запись истории, диалог чата, документ. */

import type { SearchHit } from "./api/types";

export type Tab =
  | "transcribe"
  | "history"
  | "projects"
  | "search"
  | "knowledge"
  | "chat"
  | "documents"
  | "models"
  | "connect";

export interface Route {
  tab: Tab;
  /** `#history/<id>` — открытая запись. */
  recordId: string | null;
  /** `#chat/<id>` — сохранённый диалог; `#chat` — новый. */
  conversationId: string | null;
  /** `#documents/<id>` — открытый документ. */
  documentId: string | null;
  /** `#documents/<id>/<questionId>` — открытый вопрос к документу. */
  questionId: string | null;
  /** `#search/<id>` — сохранённый ответ по архиву. */
  searchId: string | null;
  /** `#projects/<id>` — страница проекта. */
  projectId: string | null;
  /** `#knowledge/<id>` — страница базы знаний. */
  knowledgeId: string | null;
  /** `#knowledge/proposals/<id>` — предложение, которое ждёт подтверждения. */
  proposalId: string | null;
  /** Место из поиска: секунды записи (`?t=`), смещение (`?at=`) или номер сообщения (`?m=`). */
  at: number | null;
}

const EMPTY = {
  recordId: null,
  conversationId: null,
  documentId: null,
  questionId: null,
  searchId: null,
  projectId: null,
  knowledgeId: null,
  proposalId: null,
  at: null,
};

function part(value: string | undefined): string | null {
  if (value === undefined || value === "") return null;
  return decodeURIComponent(value);
}

/** Неотрицательное число из параметра адреса; мусор — `null`. */
function place(query: string | undefined, name: string, whole = true): number | null {
  const value = new URLSearchParams(query).get(name) ?? "";
  return (whole ? /^\d+$/ : /^\d+(\.\d+)?$/).test(value) ? Number(value) : null;
}

export function parseRoute(hash: string): Route {
  const [path = "", query] = hash.split("?");
  const [tab, first, second] = path.split("/");
  const id = part(first);
  switch (tab) {
    case "#chat":
      return { ...EMPTY, tab: "chat", conversationId: id, at: place(query, "m") };
    case "#history":
      return { ...EMPTY, tab: "history", recordId: id, at: place(query, "t", false) };
    case "#documents":
      return {
        ...EMPTY,
        tab: "documents",
        documentId: id,
        questionId: id === null ? null : part(second),
        at: place(query, "at"),
      };
    case "#search":
      return { ...EMPTY, tab: "search", searchId: id };
    case "#projects":
      return { ...EMPTY, tab: "projects", projectId: id };
    case "#knowledge":
      return first === "proposals"
        ? { ...EMPTY, tab: "knowledge", proposalId: part(second) }
        : { ...EMPTY, tab: "knowledge", knowledgeId: id };
    case "#models":
      return { ...EMPTY, tab: "models" };
    case "#connect":
      return { ...EMPTY, tab: "connect" };
    default:
      return { ...EMPTY, tab: "transcribe" };
  }
}

export function recordHash(id: string): string {
  return `#history/${encodeURIComponent(id)}`;
}

export function conversationHash(id: string): string {
  return `#chat/${encodeURIComponent(id)}`;
}

export function documentHash(id: string, questionId: string | null = null): string {
  const base = `#documents/${encodeURIComponent(id)}`;
  return questionId === null ? base : `${base}/${encodeURIComponent(questionId)}`;
}

export function searchHash(id: string): string {
  return `#search/${encodeURIComponent(id)}`;
}

export function projectHash(id: string): string {
  return `#projects/${encodeURIComponent(id)}`;
}

export function knowledgeHash(id: string): string {
  return `#knowledge/${encodeURIComponent(id)}`;
}

export function proposalHash(id: string): string {
  return `#knowledge/proposals/${encodeURIComponent(id)}`;
}

/** Место находки: минута записи, раздел документа, сообщение диалога. */
export function hitHash(
  hit: Pick<SearchHit, "kind" | "id" | "start" | "char_start" | "message">,
): string {
  const [base, name, at] = {
    transcription: [recordHash(hit.id), "t", hit.start] as const,
    document: [documentHash(hit.id), "at", hit.char_start] as const,
    conversation: [conversationHash(hit.id), "m", hit.message] as const,
    // страница короткая: открывается целиком
    knowledge: [knowledgeHash(hit.id), "at", null] as const,
  }[hit.kind];
  return at === null ? base : `${base}?${name}=${String(at)}`;
}
