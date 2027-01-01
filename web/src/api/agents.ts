/** Клиент `/api/agents`: какие материалы архива открыты ИИ-агентам (этап 15). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";
import type { MaterialKind } from "./types";

const URL = "/api/agents/materials";
const KINDS = ["transcription", "document", "conversation"] as const;

export interface MaterialRef {
  kind: MaterialKind;
  id: string;
}

export interface Material extends MaterialRef {
  title: string;
  created_at: string;
  allowed: boolean;
}

function parse(value: unknown): Material | null {
  if (!isRecord(value)) return null;
  const { id, title, created_at: created, allowed } = value;
  const kind = KINDS.find((known) => known === value["kind"]);
  if (
    kind === undefined ||
    typeof id !== "string" ||
    typeof title !== "string" ||
    typeof created !== "string" ||
    typeof allowed !== "boolean"
  ) {
    return null;
  }
  return { kind, id, title, created_at: created, allowed };
}

/** Готовые записи, документы и обычные диалоги, новые первыми. */
export async function getMaterials(): Promise<Material[]> {
  const data: unknown = JSON.parse(await (await request(URL)).text());
  if (!isRecord(data) || !Array.isArray(data["data"])) {
    throw new ApiError("Некорректный ответ сервера", null);
  }
  return data["data"].map(parse).filter((item) => item !== null);
}

export async function setAccess(items: readonly MaterialRef[], allowed: boolean): Promise<void> {
  const refs = items.map(({ kind, id }) => ({ kind, id }));
  await request(URL, jsonInit("PUT", { items: refs, allowed }));
}
