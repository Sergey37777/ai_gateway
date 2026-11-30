/**
 * Разбор экспорта Claude (`conversations.json`): диалог — список `chat_messages` с `sender`
 * `human`/`assistant`. Берутся текстовые блоки, рассуждения (`thinking`) и текст вложенных
 * файлов (`extracted_content`); инструменты — нет, картинок в экспорте нет.
 */

import { isRecord } from "../../api/json";
import { cleanText, fenced, finish, toDate, type Draft, type Parsed } from "./common";

type Json = Record<string, unknown>;

export function isClaudeExport(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => isRecord(item) && "chat_messages" in item);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function records(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function messageTime(message: Json): number {
  return toDate(message["created_at"])?.getTime() ?? Number.NEGATIVE_INFINITY;
}

/**
 * Сообщения на экране. Есть `parent_message_uuid` — дерево: ветка от последнего по времени
 * сообщения вверх по родителям; иначе — порядок массива.
 */
function branch(messages: Json[]): Json[] {
  if (!messages.some((m) => str(m["parent_message_uuid"]) !== null)) return messages;
  const byId = new Map<string, Json>();
  for (const message of messages) {
    const id = str(message["uuid"]);
    if (id !== null) byId.set(id, message);
  }
  let last: Json | undefined;
  for (const message of messages) {
    if (last === undefined || messageTime(message) >= messageTime(last)) last = message;
  }
  const path: Json[] = [];
  const seen = new Set<Json>();
  let current = last;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    path.push(current);
    const parent = str(current["parent_message_uuid"]);
    current = parent === null ? undefined : byId.get(parent);
  }
  return path.toReversed();
}

function join(values: string[]): string {
  return values.filter((v) => v !== "").join("\n\n");
}

function blocks(message: Json): { text: string; reasoning: string } {
  const content = records(message["content"]);
  if (content.length === 0) return { text: cleanText(str(message["text"]) ?? ""), reasoning: "" };
  const texts: string[] = [];
  const thoughts: string[] = [];
  for (const item of content) {
    if (item["type"] === "text") texts.push(cleanText(str(item["text"]) ?? ""));
    else if (item["type"] === "thinking") thoughts.push(cleanText(str(item["thinking"]) ?? ""));
  }
  return { text: join(texts), reasoning: join(thoughts) };
}

/** Вложения пользователя: текст файла — в ограде, без текста и картинки — пометка. */
function attachments(message: Json): string[] {
  const parts: string[] = [];
  const names = new Set<string>();
  for (const item of records(message["attachments"])) {
    const name = str(item["file_name"]) ?? "файл";
    names.add(name);
    const content = str(item["extracted_content"])?.replaceAll("\u0000", "") ?? "";
    parts.push(
      content.trim() === "" ? `[Файл ${name} не импортирован]` : fenced(name, content.trimEnd()),
    );
  }
  for (const item of records(message["files"])) {
    const name = str(item["file_name"]) ?? "файл";
    // тот же файл бывает и во вложениях — с текстом он уже есть
    if (!names.has(name)) parts.push(`[Файл ${name} не импортирован]`);
  }
  return parts;
}

function draftOf(message: Json, model: string | null): Draft | null {
  const { text, reasoning } = blocks(message);
  if (message["sender"] === "human") {
    const parts = [text, ...attachments(message)].filter((v) => v !== "");
    return { role: "user", text: parts.join("\n\n"), reasoning: "", model: null };
  }
  if (message["sender"] === "assistant") return { role: "assistant", text, reasoning, model };
  return null;
}

export function parseClaude(value: unknown, now: Date): Parsed {
  const parsed: Parsed = { conversations: [], empty: 0, errors: [] };
  if (!Array.isArray(value)) return parsed;
  value.forEach((item: unknown, index) => {
    if (!isRecord(item)) {
      parsed.errors.push(`Диалог ${String(index + 1)}: некорректная запись`);
      return;
    }
    const title = str(item["name"]) ?? "";
    const id = str(item["uuid"]);
    if (id === null) {
      parsed.errors.push(`«${title || `Диалог ${String(index + 1)}`}»: нет id диалога`);
      return;
    }
    const model = str(item["model"]);
    const drafts = branch(records(item["chat_messages"]))
      .map((message) => draftOf(message, model))
      .filter((draft) => draft !== null);
    const conversation = finish(
      {
        source: "claude",
        id,
        title,
        created: toDate(item["created_at"]),
        updated: toDate(item["updated_at"]),
        drafts,
      },
      now,
    );
    if (conversation === null) parsed.empty += 1;
    else parsed.conversations.push(conversation);
  });
  return parsed;
}
