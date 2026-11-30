/**
 * Чтение файла экспорта (этап 6.3): `conversations.json` или zip-архив, из которого
 * распаковываются только `conversations.json` / `conversations-NNN.json` (картинки — нет).
 * Формат определяется по содержимому.
 */

import { unzipSync } from "fflate";
import { parseChatGpt, isChatGptExport } from "./chatgpt";
import { isClaudeExport, parseClaude } from "./claude";
import type { ImportSource, Parsed } from "./common";

export const MAX_EXPORT_MB = 1024;
export const EXPORT_ACCEPT = ".json,.zip,application/json,application/zip";

const MB = 1024 * 1024;
const NOT_EXPORT = "Не похоже на экспорт ChatGPT или Claude";
const CONVERSATIONS = /(^|\/)conversations(-\d+)?\.json$/i;

export type ReadResult =
  { ok: true; source: ImportSource; parsed: Parsed } | { ok: false; message: string };

function isConversationsPath(path: string): boolean {
  const clean = path.replace(/\\/g, "/");
  if (clean.split("/").some((part) => part.startsWith(".") || part === "__MACOSX")) return false;
  return CONVERSATIONS.test(clean);
}

/** Содержимое одного или нескольких файлов экспорта → диалоги. */
export function parseExport(values: unknown[], now: Date): ReadResult {
  const items: unknown[] = [];
  for (const value of values) {
    if (!Array.isArray(value)) return { ok: false, message: NOT_EXPORT };
    const list: unknown[] = value;
    items.push(...list);
  }
  if (isChatGptExport(items))
    return { ok: true, source: "chatgpt", parsed: parseChatGpt(items, now) };
  if (isClaudeExport(items)) return { ok: true, source: "claude", parsed: parseClaude(items, now) };
  return { ok: false, message: NOT_EXPORT };
}

const utf8 = new TextDecoder("utf-8");

function parseJson(data: Uint8Array): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(utf8.decode(data)) };
  } catch {
    return { ok: false };
  }
}

export async function readExport(file: File, now: Date): Promise<ReadResult> {
  const name = file.name.toLowerCase();
  const isZip = name.endsWith(".zip");
  if (!isZip && !name.endsWith(".json")) {
    return { ok: false, message: "Выберите conversations.json или zip-архив экспорта" };
  }
  if (file.size > MAX_EXPORT_MB * MB) {
    return { ok: false, message: `Файл больше ${String(MAX_EXPORT_MB)} МБ` };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let contents: Uint8Array[];
  if (isZip) {
    let entries: Record<string, Uint8Array>;
    try {
      // фильтр: распаковываются только диалоги, картинки экспорта остаются сжатыми
      entries = unzipSync(bytes, { filter: (entry) => isConversationsPath(entry.name) });
    } catch {
      return { ok: false, message: "Не удалось распаковать архив" };
    }
    const paths = Object.keys(entries).toSorted();
    if (paths.length === 0) return { ok: false, message: "В архиве нет conversations.json" };
    contents = paths.map((path) => entries[path] ?? new Uint8Array());
  } else {
    contents = [bytes];
  }
  const values: unknown[] = [];
  for (const data of contents) {
    const parsed = parseJson(data);
    if (!parsed.ok) return { ok: false, message: NOT_EXPORT };
    values.push(parsed.value);
  }
  return parseExport(values, now);
}
