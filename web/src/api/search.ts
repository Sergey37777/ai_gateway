/** Клиент поиска по архиву `/api/search` (этап 11). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";
import type { SearchFailure, SearchHit, SearchKind, SearchResult, SearchStatus } from "./types";

const BASE = "/api/search";
const KINDS = ["transcription", "document", "conversation", "knowledge"] as const;

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function numberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function parseKind(value: unknown): SearchKind | undefined {
  return KINDS.find((kind) => kind === value);
}

export function parseHit(value: unknown): SearchHit | null {
  if (!isRecord(value)) return null;
  const kind = parseKind(value["kind"]);
  const { id, title, caption, text, score, start, end, speakers, message } = value;
  const { created_at: created, char_start: charStart, char_end: charEnd } = value;
  if (
    kind === undefined ||
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof caption !== "string" ||
    typeof created !== "string" ||
    typeof text !== "string" ||
    typeof score !== "number" ||
    !Array.isArray(speakers) ||
    !numberOrNull(start) ||
    !numberOrNull(end) ||
    !numberOrNull(charStart) ||
    !numberOrNull(charEnd) ||
    !numberOrNull(message)
  ) {
    return null;
  }
  return {
    kind,
    id,
    title,
    caption,
    created_at: created,
    text,
    score,
    start,
    end,
    speakers: speakers.filter((name): name is string => typeof name === "string"),
    char_start: charStart,
    char_end: charEnd,
    message,
  };
}

/** Без `kinds` — по всему архиву и базе знаний; с `project` — только его материалы. */
export async function searchArchive(
  body: { query: string; kinds?: SearchKind[]; limit?: number; project?: string },
  signal?: AbortSignal,
): Promise<SearchResult> {
  const response = await request(BASE, {
    ...jsonInit("POST", body),
    ...(signal !== undefined && { signal }),
  });
  const data: unknown = JSON.parse(await response.text());
  if (!isRecord(data) || !Array.isArray(data["data"])) throw invalid();
  const { mode } = data;
  if (mode !== "hybrid" && mode !== "words") throw invalid();
  return { mode, data: data["data"].map(parseHit).filter((hit) => hit !== null) };
}

function parseFailure(value: unknown): SearchFailure | null {
  if (!isRecord(value)) return null;
  const kind = parseKind(value["kind"]);
  const { id, title, message } = value;
  if (
    kind === undefined ||
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof message !== "string"
  ) {
    return null;
  }
  return { kind, id, title, message };
}

/** Модель поиска и ход индексации. */
export async function getSearchStatus(): Promise<SearchStatus> {
  const data: unknown = JSON.parse(await (await request(`${BASE}/status`)).text());
  if (!isRecord(data)) throw invalid();
  const { enabled, available, model, total, indexed, failed } = data;
  if (
    typeof enabled !== "boolean" ||
    typeof available !== "boolean" ||
    (model !== null && typeof model !== "string") ||
    typeof total !== "number" ||
    typeof indexed !== "number" ||
    !Array.isArray(failed)
  ) {
    throw invalid();
  }
  return {
    enabled,
    available,
    model,
    total,
    indexed,
    failed: failed.map(parseFailure).filter((item) => item !== null),
  };
}
