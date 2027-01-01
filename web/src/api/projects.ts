/** Клиент `/api/projects`: проекты и их материалы (этап 16). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";
import type { MaterialKind } from "./types";

const BASE = "/api/projects";
const KINDS = ["transcription", "document", "conversation"] as const;

export interface ItemRef {
  kind: MaterialKind;
  id: string;
}

export interface ProjectFields {
  name: string;
  /** Имена и термины для распознавания. */
  hint: string;
  /** Указания модели. */
  instructions: string;
  /** Модель новых вопросов; `null` — как без проекта. */
  model: string | null;
}

export interface Project extends ProjectFields {
  id: string;
  created_at: string;
  items: ItemRef[];
}

export interface ProjectMaterial extends ItemRef {
  title: string;
  created_at: string;
  /** Ответ модели по архиву: открывается на вкладке поиска. */
  answer: boolean;
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function parseRef(value: unknown): ItemRef | null {
  if (!isRecord(value)) return null;
  const { id } = value;
  const kind = KINDS.find((known) => known === value["kind"]);
  return kind === undefined || typeof id !== "string" ? null : { kind, id };
}

function parseProject(value: unknown): Project {
  if (!isRecord(value)) throw invalid();
  const { id, name, hint, instructions, model, created_at: created, items } = value;
  if (
    typeof id !== "string" ||
    typeof name !== "string" ||
    typeof hint !== "string" ||
    typeof instructions !== "string" ||
    (model !== null && typeof model !== "string") ||
    typeof created !== "string" ||
    !Array.isArray(items)
  ) {
    throw invalid();
  }
  return {
    id,
    name,
    hint,
    instructions,
    model,
    created_at: created,
    items: items.map(parseRef).filter((item) => item !== null),
  };
}

function parseMaterial(value: unknown): ProjectMaterial | null {
  const ref = parseRef(value);
  if (ref === null || !isRecord(value)) return null;
  const { title, created_at: created, answer } = value;
  if (typeof title !== "string" || typeof created !== "string" || typeof answer !== "boolean") {
    return null;
  }
  return { ...ref, title, created_at: created, answer };
}

async function readList(url: string): Promise<unknown[]> {
  const data: unknown = JSON.parse(await (await request(url)).text());
  if (!isRecord(data) || !Array.isArray(data["data"])) throw invalid();
  const items: unknown[] = data["data"];
  return items;
}

/** Проекты по названию, со ссылками на материалы. */
export async function getProjects(): Promise<Project[]> {
  return (await readList(BASE)).map(parseProject);
}

/** Всё, что может быть в проекте, новое первым. */
export async function getProjectMaterials(): Promise<ProjectMaterial[]> {
  return (await readList(`${BASE}/materials`)).map(parseMaterial).filter((m) => m !== null);
}

export async function createProject(
  fields: Partial<ProjectFields> & { name: string },
): Promise<Project> {
  return parseProject(JSON.parse(await (await request(BASE, jsonInit("POST", fields))).text()));
}

export async function updateProject(id: string, fields: Partial<ProjectFields>): Promise<Project> {
  const url = `${BASE}/${encodeURIComponent(id)}`;
  return parseProject(JSON.parse(await (await request(url, jsonInit("PATCH", fields))).text()));
}

/** Материалы остаются в архиве. */
export async function deleteProject(id: string): Promise<void> {
  await request(`${BASE}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** `null` — убрать из проекта. */
export async function moveItems(items: readonly ItemRef[], project: string | null): Promise<void> {
  const refs = items.map(({ kind, id }) => ({ kind, id }));
  await request(`${BASE}/materials`, jsonInit("PUT", { items: refs, project }));
}
