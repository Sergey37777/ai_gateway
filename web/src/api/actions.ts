/** Клиент `/api/actions`: задачи и решения из встреч (этап 17). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

const BASE = "/api/actions";
const KINDS = ["task", "decision"] as const;
const STATUSES = ["proposed", "open", "done", "rejected"] as const;

export type ActionKind = (typeof KINDS)[number];
/** Предложено моделью → принято → (задача) выполнено; отклонённое снова не предлагается. */
export type ActionStatus = (typeof STATUSES)[number];

/** Чей список: проекта или одной записи. */
export interface ActionScope {
  kind: "project" | "transcription";
  id: string;
}

/** Найдено моделью; `start` — секунда записи. */
export interface FoundAction {
  kind: ActionKind;
  text: string;
  owner: string;
  due: string;
  start: number | null;
}

export interface ActionFields {
  kind: ActionKind;
  text: string;
  owner: string;
  /** Срок словами, как сказали. */
  due: string;
  /** `ГГГГ-ММ-ДД` — точная дата, её ставит пользователь. */
  due_date: string | null;
}

export interface ActionItem extends ActionFields {
  id: string;
  status: ActionStatus;
  start: number | null;
  /** Текст модели до правок; пусто — добавлено вручную. */
  original: string;
  /** Название удалённой записи. */
  source: string;
  transcription: string | null;
}

/** Распознанная запись; `scanned_at: null` — задач в ней ещё не искали. */
export interface ScannedRecord {
  id: string;
  title: string;
  scanned_at: string | null;
}

export interface Board {
  items: ActionItem[];
  records: ScannedRecord[];
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function parseItem(value: unknown): ActionItem {
  if (!isRecord(value)) throw invalid();
  const { id, text, owner, due, due_date: date, start, original, source, transcription } = value;
  const kind = KINDS.find((known) => known === value["kind"]);
  const status = STATUSES.find((known) => known === value["status"]);
  if (
    kind === undefined ||
    status === undefined ||
    typeof id !== "string" ||
    typeof text !== "string" ||
    typeof owner !== "string" ||
    typeof due !== "string" ||
    (date !== null && typeof date !== "string") ||
    (start !== null && typeof start !== "number") ||
    typeof original !== "string" ||
    typeof source !== "string" ||
    (transcription !== null && typeof transcription !== "string")
  ) {
    throw invalid();
  }
  return {
    id,
    kind,
    status,
    text,
    owner,
    due,
    due_date: date,
    start,
    original,
    source,
    transcription,
  };
}

function parseScanned(value: unknown): ScannedRecord {
  if (!isRecord(value)) throw invalid();
  const { id, title, scanned_at: scanned } = value;
  if (
    typeof id !== "string" ||
    typeof title !== "string" ||
    (scanned !== null && typeof scanned !== "string")
  ) {
    throw invalid();
  }
  return { id, title, scanned_at: scanned };
}

async function send(url: string, init?: RequestInit): Promise<unknown> {
  return JSON.parse(await (await request(url, init)).text());
}

/** Пункты в порядке появления и готовые записи. */
export async function getBoard(scope: ActionScope): Promise<Board> {
  const query = new URLSearchParams({ [scope.kind]: scope.id });
  const data = await send(`${BASE}?${query.toString()}`);
  if (!isRecord(data) || !Array.isArray(data["data"]) || !Array.isArray(data["records"])) {
    throw invalid();
  }
  const items: unknown[] = data["data"];
  const records: unknown[] = data["records"];
  return { items: items.map(parseItem), records: records.map(parseScanned) };
}

/** Добавленное вручную сразу принято. */
export async function createAction(scope: ActionScope, fields: ActionFields): Promise<ActionItem> {
  return parseItem(await send(BASE, jsonInit("POST", { ...fields, [scope.kind]: scope.id })));
}

export async function updateAction(
  id: string,
  changes: Partial<ActionFields & { status: ActionStatus }>,
): Promise<ActionItem> {
  return parseItem(await send(`${BASE}/${encodeURIComponent(id)}`, jsonInit("PATCH", changes)));
}

export async function setActionsStatus(
  items: readonly string[],
  status: "open" | "rejected",
): Promise<void> {
  await request(BASE, jsonInit("PATCH", { items, status }));
}

export async function deleteAction(id: string): Promise<void> {
  await request(`${BASE}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Заменяет непринятые предложения записи; запись считается просмотренной. */
export async function saveScan(record: string, items: readonly FoundAction[]): Promise<void> {
  await request(`${BASE}/scans/${encodeURIComponent(record)}`, jsonInit("PUT", { items }));
}
