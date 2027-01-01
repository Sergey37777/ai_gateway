/** Клиент `/api/knowledge`: страницы базы знаний и предложения агентов (этап 18). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

const BASE = "/api/knowledge";

export const SECTION_IDS = [
  "problem",
  "symptoms",
  "cause",
  "solution",
  "verification",
  "failed_attempts",
  "applies_to",
] as const;
export type Section = (typeof SECTION_IDS)[number];
/** Только заполненные разделы. */
export type Sections = Partial<Record<Section, string>>;

export interface PageText {
  title: string;
  sections: Sections;
}

export interface PageHead {
  id: string;
  title: string;
  project: string | null;
  revision: number;
  updated_at: string;
}

export interface PageVersion {
  revision: number;
  /** Пусто — правил пользователь. */
  author: string;
  reason: string;
  created_at: string;
}

export interface KnowledgePage extends PageHead, PageText {
  /** Готовый Markdown: его же читают агенты. */
  text: string;
  created_at: string;
  /** Нынешний текст уже находится поиском. */
  searchable: boolean;
  versions: PageVersion[];
}

export interface ProposalHead {
  id: string;
  /** Страница, к которой это дополнение; `null` — новая. */
  page: string | null;
  title: string;
  author: string;
  created_at: string;
}

/** Поле страницы. */
export type Place = "title" | Section;

/** Предложение; `title`, `sections` и `text` — какой страница станет после принятия. */
export interface KnowledgeProposal extends PageText {
  id: string;
  page: KnowledgePage | null;
  /** Версия, которую читал агент. */
  base_revision: number | null;
  text: string;
  author: string;
  reason: string;
  created_at: string;
  similar: { id: string; title: string }[];
  /** Где есть похожее на секрет. */
  warnings: Place[];
}

export interface KnowledgeList {
  pages: PageHead[];
  proposals: ProposalHead[];
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function field(value: Record<string, unknown>, name: string): string {
  const found = value[name];
  if (typeof found !== "string") throw invalid();
  return found;
}

function nullable(value: Record<string, unknown>, name: string): string | null {
  return value[name] === null ? null : field(value, name);
}

function number(value: Record<string, unknown>, name: string): number {
  const found = value[name];
  if (typeof found !== "number") throw invalid();
  return found;
}

function list(value: Record<string, unknown>, name: string): Record<string, unknown>[] {
  const found = value[name];
  if (!Array.isArray(found) || !found.every(isRecord)) throw invalid();
  return found;
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalid();
  return value;
}

function parseText(value: Record<string, unknown>): PageText & { text: string } {
  const raw = value["sections"];
  if (!isRecord(raw) || Array.isArray(raw)) throw invalid();
  const sections: Sections = {};
  for (const id of SECTION_IDS) {
    if (raw[id] !== undefined) sections[id] = field(raw, id);
  }
  return { title: field(value, "title"), sections, text: field(value, "text") };
}

function parseHead(value: Record<string, unknown>): PageHead {
  return {
    id: field(value, "id"),
    title: field(value, "title"),
    project: nullable(value, "project"),
    revision: number(value, "revision"),
    updated_at: field(value, "updated_at"),
  };
}

function parseVersion(value: Record<string, unknown>): PageVersion {
  return {
    revision: number(value, "revision"),
    author: field(value, "author"),
    reason: field(value, "reason"),
    created_at: field(value, "created_at"),
  };
}

function parsePage(raw: unknown): KnowledgePage {
  const value = record(raw);
  const { searchable } = value;
  if (typeof searchable !== "boolean") throw invalid();
  return {
    ...parseHead(value),
    ...parseText(value),
    created_at: field(value, "created_at"),
    searchable,
    versions: list(value, "versions").map(parseVersion),
  };
}

function parsePlaces(value: unknown): Place[] {
  if (!Array.isArray(value)) throw invalid();
  return (["title", ...SECTION_IDS] as const).filter((place) => value.includes(place));
}

function parseProposal(raw: unknown): KnowledgeProposal {
  const value = record(raw);
  const { page } = value;
  return {
    ...parseText(value),
    id: field(value, "id"),
    page: page === null ? null : parsePage(page),
    base_revision: value["base_revision"] === null ? null : number(value, "base_revision"),
    author: field(value, "author"),
    reason: field(value, "reason"),
    created_at: field(value, "created_at"),
    similar: list(value, "similar").map((item) => ({
      id: field(item, "id"),
      title: field(item, "title"),
    })),
    warnings: parsePlaces(value["warnings"]),
  };
}

async function send(url: string, init?: RequestInit): Promise<unknown> {
  const data: unknown = JSON.parse(await (await request(url, init)).text());
  return data;
}

const pageUrl = (id: string) => `${BASE}/pages/${encodeURIComponent(id)}`;
const proposalUrl = (id: string) => `${BASE}/proposals/${encodeURIComponent(id)}`;

/** Принятые страницы по названию и предложения, старые первыми. */
export async function listKnowledge(): Promise<KnowledgeList> {
  const data = record(await send(BASE));
  return {
    pages: list(data, "pages").map(parseHead),
    proposals: list(data, "proposals").map((value) => ({
      id: field(value, "id"),
      page: nullable(value, "page"),
      title: field(value, "title"),
      author: field(value, "author"),
      created_at: field(value, "created_at"),
    })),
  };
}

export async function getPage(id: string): Promise<KnowledgePage> {
  return parsePage(await send(pageUrl(id)));
}

export async function getVersion(
  id: string,
  revision: number,
): Promise<PageVersion & PageText & { text: string }> {
  const data = record(await send(`${pageUrl(id)}/versions/${String(revision)}`));
  return { ...parseVersion(data), ...parseText(data) };
}

/** `revision` — версия на экране: страницу изменили — 409 `knowledge_conflict`. */
export async function savePage(
  id: string,
  revision: number,
  { title, sections }: PageText,
): Promise<KnowledgePage> {
  return parsePage(await send(pageUrl(id), jsonInit("PUT", { revision, title, sections })));
}

/** Текст старой версии становится новой. */
export async function restoreVersion(
  id: string,
  revision: number,
  version: number,
): Promise<KnowledgePage> {
  return parsePage(await send(`${pageUrl(id)}/restore`, jsonInit("POST", { revision, version })));
}

export async function setPageProject(id: string, project: string | null): Promise<KnowledgePage> {
  return parsePage(await send(`${pageUrl(id)}/project`, jsonInit("PUT", { project })));
}

export async function deletePage(id: string): Promise<void> {
  await request(pageUrl(id), { method: "DELETE" });
}

export async function getProposal(id: string): Promise<KnowledgeProposal> {
  return parseProposal(await send(proposalUrl(id)));
}

/** Где в черновике похожее на секрет; на сервере ничего не сохраняется. */
export async function checkSecrets({ title, sections }: PageText): Promise<Place[]> {
  const data = record(await send(`${BASE}/check`, jsonInit("POST", { title, sections })));
  return parsePlaces(data["warnings"]);
}

/** Принимается показанный текст; `revision` — страницы на экране, у новой — `null`. */
export async function acceptProposal(
  id: string,
  revision: number | null,
  { title, sections }: PageText,
  project: string | null = null,
): Promise<KnowledgePage> {
  const body = { revision, title, sections, ...(project !== null && { project }) };
  return parsePage(await send(`${proposalUrl(id)}/accept`, jsonInit("POST", body)));
}

/** Удаляется совсем. */
export async function rejectProposal(id: string): Promise<void> {
  await request(proposalUrl(id), { method: "DELETE" });
}
