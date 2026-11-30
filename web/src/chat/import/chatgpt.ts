/**
 * Разбор экспорта ChatGPT (`conversations.json`): диалог — дерево узлов `mapping`, на экране была
 * ветка от корня до `current_node`. Берутся текст пользователя и ассистента, рассуждения
 * (`thoughts`, канал `commentary`) и код Code Interpreter; инструменты и скрытое — нет.
 */

import { isRecord } from "../../api/json";
import { cleanText, finish, toDate, type Draft, type Parsed } from "./common";

type Json = Record<string, unknown>;

const IMAGE_NOTE = "[Изображение не импортировано]";

export function isChatGptExport(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => isRecord(item) && "mapping" in item);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function record(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function nodeTime(node: Json): number {
  const time = record(node["message"])["create_time"];
  return typeof time === "number" ? time : Number.NEGATIVE_INFINITY;
}

/** Лист, с которого строится ветка: `current_node`, иначе самый поздний лист. */
function leaf(mapping: Json, current: unknown): string | null {
  if (typeof current === "string" && isRecord(mapping[current])) return current;
  let best: string | null = null;
  let bestTime = Number.NEGATIVE_INFINITY;
  for (const [id, value] of Object.entries(mapping)) {
    const node = record(value);
    const children = node["children"];
    if (Array.isArray(children) && children.length > 0) continue;
    const time = nodeTime(node);
    if (best === null || time > bestTime) {
      best = id;
      bestTime = time;
    }
  }
  return best;
}

/** Узлы ветки от корня до листа; цикл в `parent` обрывает подъём. */
function branch(mapping: Json, current: unknown): Json[] {
  const path: Json[] = [];
  const seen = new Set<string>();
  let id = leaf(mapping, current);
  while (id !== null && !seen.has(id)) {
    seen.add(id);
    const node = record(mapping[id]);
    path.push(node);
    id = str(node["parent"]);
  }
  return path.toReversed();
}

function partsText(content: Json): string {
  const parts = content["parts"];
  if (!Array.isArray(parts)) return "";
  const texts: string[] = [];
  for (const part of parts) {
    if (typeof part === "string") texts.push(cleanText(part));
    else if (isRecord(part) && part["content_type"] === "image_asset_pointer") {
      texts.push(IMAGE_NOTE);
    } else if (isRecord(part) && part["content_type"] === "audio_transcription") {
      // голосовой режим: расшифровка речи; само аудио не импортируется
      texts.push(cleanText(str(part["text"]) ?? ""));
    }
  }
  return texts.filter((value) => value !== "").join("\n\n");
}

function codeBlock(code: string): string {
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}python\n${code.trim()}\n${fence}`;
}

function thoughts(content: Json): string {
  const items = content["thoughts"];
  if (!Array.isArray(items)) return "";
  return items
    .map((item) => str(record(item)["content"]) ?? "")
    .filter((value) => value.trim() !== "")
    .join("\n\n");
}

function isHidden(message: Json): boolean {
  return (
    record(message["metadata"])["is_visually_hidden_from_conversation"] === true ||
    message["weight"] === 0
  );
}

/** Сообщение узла → черновик; `null` — узел не нужен. */
function draftOf(message: Json, defaultModel: string | null): Draft | null {
  if (isHidden(message)) return null;
  const role = record(message["author"])["role"];
  const content = record(message["content"]);
  const type = content["content_type"];
  const isText = type === "text" || type === "multimodal_text";
  if (role === "user") {
    return isText ? { role: "user", text: partsText(content), reasoning: "", model: null } : null;
  }
  if (role !== "assistant") return null;
  const model = str(record(message["metadata"])["model_slug"]) ?? defaultModel;
  const answer = (text: string, reasoning: string): Draft => ({
    role: "assistant",
    text,
    reasoning,
    model,
  });
  const recipient = message["recipient"] ?? "all";
  if (type === "thoughts") return answer("", thoughts(content));
  if (type === "code" && recipient === "python") {
    const code = str(content["text"]);
    return code === null ? null : answer(codeBlock(code), "");
  }
  if (!isText || recipient !== "all") return null;
  const text = partsText(content);
  return message["channel"] === "commentary" ? answer("", text) : answer(text, "");
}

export function parseChatGpt(value: unknown, now: Date): Parsed {
  const parsed: Parsed = { conversations: [], empty: 0, errors: [] };
  if (!Array.isArray(value)) return parsed;
  value.forEach((item: unknown, index) => {
    if (!isRecord(item)) {
      parsed.errors.push(`Диалог ${String(index + 1)}: некорректная запись`);
      return;
    }
    const title = str(item["title"]) ?? "";
    const id = str(item["id"]) ?? str(item["conversation_id"]);
    if (id === null) {
      parsed.errors.push(`«${title || `Диалог ${String(index + 1)}`}»: нет id диалога`);
      return;
    }
    const defaultModel = str(item["default_model_slug"]);
    const drafts = branch(record(item["mapping"]), item["current_node"])
      .map((node) => (isRecord(node["message"]) ? draftOf(node["message"], defaultModel) : null))
      .filter((draft) => draft !== null);
    const conversation = finish(
      {
        source: "chatgpt",
        id,
        title,
        created: toDate(item["create_time"]),
        updated: toDate(item["update_time"]),
        drafts,
      },
      now,
    );
    if (conversation === null) parsed.empty += 1;
    else parsed.conversations.push(conversation);
  });
  return parsed;
}
