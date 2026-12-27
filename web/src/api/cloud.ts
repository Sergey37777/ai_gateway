/** Клиент облачных моделей: `/api/cloud…` (этап 13). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

export interface CloudOffer {
  id: string;
  title: string;
  context_length: number;
  /** USD за миллион токенов. */
  input_price: number;
  output_price: number;
  vision: boolean;
  tools: boolean;
}

export interface CloudModel {
  name: string;
  model: string;
  title: string;
  context_length: number;
  input_price: number;
  output_price: number;
}

export interface CloudState {
  connected: boolean;
  /** Последние знаки ключа; сам ключ шлюз не отдаёт. */
  key_hint: string | null;
  /** Ключ задан переменной окружения: в UI его не сменить. */
  key_from_env: boolean;
  monthly_limit_usd: number;
  /** `null` — OpenRouter не сообщил расход, причина в `error`. */
  spent_usd: number | null;
  private: boolean;
  error: string | null;
  models: CloudModel[];
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function parseModel(value: unknown): CloudModel | null {
  if (!isRecord(value)) return null;
  const { name, model, title, context_length: context } = value;
  const { input_price: input, output_price: output } = value;
  if (typeof name !== "string" || typeof model !== "string" || typeof title !== "string") {
    return null;
  }
  if (typeof context !== "number" || typeof input !== "number" || typeof output !== "number") {
    return null;
  }
  return { name, model, title, context_length: context, input_price: input, output_price: output };
}

function parseOffer(value: unknown): CloudOffer | null {
  if (!isRecord(value)) return null;
  const { id, title, context_length: context, input_price: input, output_price: output } = value;
  if (typeof id !== "string" || typeof title !== "string" || typeof context !== "number") {
    return null;
  }
  if (typeof input !== "number" || typeof output !== "number") return null;
  return {
    id,
    title,
    context_length: context,
    input_price: input,
    output_price: output,
    vision: value["vision"] === true,
    tools: value["tools"] === true,
  };
}

function parseAll<T>(value: unknown, parse: (item: unknown) => T | null): T[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map(parse).filter((item): item is NonNullable<typeof item> => item !== null);
}

export function parseCloud(value: unknown): CloudState {
  if (!isRecord(value) || typeof value["monthly_limit_usd"] !== "number") throw invalid();
  const { key_hint: hint, spent_usd: spent, error } = value;
  return {
    connected: value["connected"] === true,
    key_hint: typeof hint === "string" ? hint : null,
    key_from_env: value["key_from_env"] === true,
    monthly_limit_usd: value["monthly_limit_usd"],
    spent_usd: typeof spent === "number" ? spent : null,
    private: value["private"] === true,
    error: typeof error === "string" ? error : null,
    models: parseAll(value["models"], parseModel),
  };
}

async function state(url: string, init?: RequestInit): Promise<CloudState> {
  return parseCloud(JSON.parse(await (await request(url, init)).text()));
}

export function getCloud(): Promise<CloudState> {
  return state("/api/cloud");
}

export function setCloudKey(key: string): Promise<CloudState> {
  return state("/api/cloud/key", jsonInit("PUT", { key }));
}

export async function removeCloudKey(): Promise<void> {
  await request("/api/cloud/key", { method: "DELETE" });
}

export function configureCloud(patch: {
  monthly_limit_usd?: number;
  private?: boolean;
}): Promise<CloudState> {
  return state("/api/cloud", jsonInit("PATCH", patch));
}

export async function getCloudCatalog(): Promise<CloudOffer[]> {
  const body: unknown = JSON.parse(await (await request("/api/cloud/catalog")).text());
  return parseAll(isRecord(body) ? body["data"] : null, parseOffer);
}

export async function addCloudModel(model: string, name: string): Promise<void> {
  await request("/api/cloud/models", jsonInit("POST", { model, name }));
}

export async function deleteCloudModel(name: string): Promise<void> {
  await request(`/api/cloud/models/${encodeURIComponent(name)}`, { method: "DELETE" });
}
