/** Клиент браузера моделей: `/api/gpu`, `/api/catalog…`, `/api/models…` (этап 12). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

export interface GpuInfo {
  /** `null` — видеокарты NVIDIA нет. */
  gpu: { name: string; total_mb: number; used_mb: number } | null;
  /** Занято системой, пока моделей в памяти нет. */
  baseline_mb: number;
  /** `false` — в `baseline_mb` входят и загруженные сейчас модели. */
  baseline_known: boolean;
  /** Сколько займёт модель распознавания по умолчанию. */
  whisper_mb: number;
}

export interface CatalogItem {
  source: string;
  title: string;
  downloads: number;
  likes: number;
  context_length: number | null;
  gated: boolean;
}

export interface ModelVariant {
  source: string;
  tag: string;
  /** Сколько скачать, байт. */
  size: number;
  /** Память без контекста, байт. */
  base_bytes: number;
}

export interface ContextSize {
  tokens: number;
  bytes: number;
}

export interface ModelDetails {
  source: string;
  context_length: number | null;
  vision: boolean;
  /** Только файлы, разбитые на части, — Ollama их не ставит. */
  sharded: boolean;
  variants: ModelVariant[];
  /** Память контекста по размерам окна; пусто — оценить нельзя. */
  context: ContextSize[];
}

export interface InstalledModel {
  name: string;
  source: string;
  context_length: number;
  max_context_length: number | null;
  size: number;
  checking: boolean;
  partly_in_ram: boolean;
  check: { vram_mb: number | null; tokens_per_second: number | null; error: string | null } | null;
}

const STAGES = ["queued", "preparing", "downloading", "creating", "checking", "failed"] as const;
export type InstallStage = (typeof STAGES)[number];

export interface ModelInstall {
  name: string;
  source: string;
  stage: InstallStage;
  completed: number;
  total: number;
  error: string | null;
}

export interface OllamaModel {
  source: string;
  size: number;
}

export interface ModelList {
  data: InstalledModel[];
  installs: ModelInstall[];
  /** Модели Ollama, которых нет в шлюзе. */
  ollama: OllamaModel[];
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

async function json(url: string, init?: RequestInit): Promise<unknown> {
  return JSON.parse(await (await request(url, init)).text());
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function parseList<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) return [];
  return value.map(parse).filter((item): item is NonNullable<typeof item> => item !== null);
}

export function parseGpu(value: unknown): GpuInfo | null {
  if (!isRecord(value)) return null;
  const { gpu, baseline_mb: baseline, whisper_mb: whisper } = value;
  if (typeof baseline !== "number" || typeof whisper !== "number") return null;
  const rest = {
    baseline_mb: baseline,
    baseline_known: value["baseline_known"] === true,
    whisper_mb: whisper,
  };
  if (gpu === null) return { gpu: null, ...rest };
  if (!isRecord(gpu)) return null;
  const { name, total_mb: total, used_mb: used } = gpu;
  if (typeof name !== "string" || typeof total !== "number" || typeof used !== "number") {
    return null;
  }
  return { gpu: { name, total_mb: total, used_mb: used }, ...rest };
}

function parseItem(value: unknown): CatalogItem | null {
  if (!isRecord(value)) return null;
  const { source, title, downloads, likes } = value;
  if (typeof source !== "string" || typeof title !== "string") return null;
  return {
    source,
    title,
    downloads: numberOrNull(downloads) ?? 0,
    likes: numberOrNull(likes) ?? 0,
    context_length: numberOrNull(value["context_length"]),
    gated: value["gated"] === true,
  };
}

function parseVariant(value: unknown): ModelVariant | null {
  if (!isRecord(value)) return null;
  const { source, tag, size, base_bytes: base } = value;
  if (
    typeof source !== "string" ||
    typeof tag !== "string" ||
    typeof size !== "number" ||
    typeof base !== "number"
  ) {
    return null;
  }
  return { source, tag, size, base_bytes: base };
}

function parseContext(value: unknown): ContextSize | null {
  if (!isRecord(value)) return null;
  const { tokens, bytes } = value;
  return typeof tokens === "number" && typeof bytes === "number" ? { tokens, bytes } : null;
}

export function parseDetails(value: unknown): ModelDetails | null {
  if (!isRecord(value) || typeof value["source"] !== "string") return null;
  return {
    source: value["source"],
    context_length: numberOrNull(value["context_length"]),
    vision: value["vision"] === true,
    sharded: value["sharded"] === true,
    variants: parseList(value["variants"], parseVariant),
    context: parseList(value["context"], parseContext),
  };
}

function parseInstalled(value: unknown): InstalledModel | null {
  if (!isRecord(value)) return null;
  const { name, source, context_length: context, size, check } = value;
  if (
    typeof name !== "string" ||
    typeof source !== "string" ||
    typeof context !== "number" ||
    typeof size !== "number"
  ) {
    return null;
  }
  return {
    name,
    source,
    context_length: context,
    max_context_length: numberOrNull(value["max_context_length"]),
    size,
    checking: value["checking"] === true,
    partly_in_ram: value["partly_in_ram"] === true,
    check: isRecord(check)
      ? {
          vram_mb: numberOrNull(check["vram_mb"]),
          tokens_per_second: numberOrNull(check["tokens_per_second"]),
          error: typeof check["error"] === "string" ? check["error"] : null,
        }
      : null,
  };
}

function parseInstall(value: unknown): ModelInstall | null {
  if (!isRecord(value)) return null;
  const { name, source, error } = value;
  const stage = STAGES.find((s) => s === value["stage"]);
  if (typeof name !== "string" || typeof source !== "string" || stage === undefined) return null;
  return {
    name,
    source,
    stage,
    completed: numberOrNull(value["completed"]) ?? 0,
    total: numberOrNull(value["total"]) ?? 0,
    error: typeof error === "string" ? error : null,
  };
}

function parseOllama(value: unknown): OllamaModel | null {
  if (!isRecord(value) || typeof value["source"] !== "string") return null;
  return { source: value["source"], size: numberOrNull(value["size"]) ?? 0 };
}

export async function getGpu(): Promise<GpuInfo> {
  const gpu = parseGpu(await json("/api/gpu"));
  if (gpu === null) throw invalid();
  return gpu;
}

export async function searchCatalog(
  params: { q: string; everyone: boolean },
  signal?: AbortSignal,
): Promise<CatalogItem[]> {
  const query = new URLSearchParams();
  if (params.q !== "") query.set("q", params.q);
  if (params.everyone) query.set("all", "true");
  const data = await json(`/api/catalog?${query.toString()}`, signal ? { signal } : {});
  if (!isRecord(data) || !Array.isArray(data["data"])) throw invalid();
  return parseList(data["data"], parseItem);
}

export async function getModelDetails(source: string, signal?: AbortSignal): Promise<ModelDetails> {
  const query = new URLSearchParams({ source });
  const details = parseDetails(
    await json(`/api/catalog/model?${query.toString()}`, signal ? { signal } : {}),
  );
  if (details === null) throw invalid();
  return details;
}

export async function listModels(): Promise<ModelList> {
  const data = await json("/api/models");
  if (!isRecord(data) || !Array.isArray(data["data"])) throw invalid();
  return {
    data: parseList(data["data"], parseInstalled),
    installs: parseList(data["installs"], parseInstall),
    ollama: parseList(data["ollama"], parseOllama),
  };
}

function path(name: string): string {
  return `/api/models/${encodeURIComponent(name)}`;
}

export async function installModel(body: {
  source: string;
  name: string;
  context_length: number;
}): Promise<void> {
  await request("/api/models", jsonInit("POST", body));
}

export async function setModelContext(name: string, contextLength: number): Promise<void> {
  await request(path(name), jsonInit("PATCH", { context_length: contextLength }));
}

export async function checkModel(name: string): Promise<void> {
  await request(`${path(name)}/check`, { method: "POST" });
}

/** Удаляет модель, отменяет установку или убирает неудачную. */
export async function deleteModel(name: string): Promise<void> {
  await request(path(name), { method: "DELETE" });
}
