/** Клиент сторонних шлюзов: `/api/gateways…` (этап 14). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

export interface GatewayModel {
  name: string;
  /** Имя модели у самого шлюза. */
  model: string;
  context_length: number;
}

export interface Gateway {
  id: string;
  name: string;
  url: string;
  /** Последние знаки ключа (у короткого — пусто); `null` — ключа нет. */
  key_hint: string | null;
  models: GatewayModel[];
}

export interface GatewayCatalog {
  /** Отдаёт ли шлюз список моделей. */
  listed: boolean;
  data: { id: string; context_length: number | null }[];
}

export interface GatewayInput {
  name: string;
  url: string;
  /** Нет поля — при правке оставить прежний ключ. */
  key?: string;
}

export interface CheckResult {
  reply: string;
  /** Как назвал модель сам шлюз. */
  model: string | null;
}

function invalid(): ApiError {
  return new ApiError("Некорректный ответ сервера", null);
}

function parseModel(value: unknown): GatewayModel {
  if (!isRecord(value)) throw invalid();
  const { name, model, context_length: context } = value;
  if (typeof name !== "string" || typeof model !== "string" || typeof context !== "number") {
    throw invalid();
  }
  return { name, model, context_length: context };
}

export function parseGateway(value: unknown): Gateway {
  if (!isRecord(value)) throw invalid();
  const { id, name, url, key_hint: hint, models } = value;
  if (typeof id !== "string" || typeof name !== "string" || typeof url !== "string") {
    throw invalid();
  }
  if (!Array.isArray(models)) throw invalid();
  return {
    id,
    name,
    url,
    key_hint: typeof hint === "string" ? hint : null,
    models: models.map(parseModel),
  };
}

async function json(url: string, init?: RequestInit): Promise<unknown> {
  return JSON.parse(await (await request(url, init)).text());
}

export async function getGateways(): Promise<Gateway[]> {
  const body = await json("/api/gateways");
  if (!isRecord(body) || !Array.isArray(body["data"])) throw invalid();
  return body["data"].map(parseGateway);
}

export async function createGateway(input: GatewayInput): Promise<void> {
  await request("/api/gateways", jsonInit("POST", input));
}

export async function updateGateway(id: string, input: GatewayInput): Promise<void> {
  await request(`/api/gateways/${id}`, jsonInit("PATCH", input));
}

export async function deleteGateway(id: string): Promise<void> {
  await request(`/api/gateways/${id}`, { method: "DELETE" });
}

export async function getGatewayCatalog(id: string): Promise<GatewayCatalog> {
  const body = await json(`/api/gateways/${id}/catalog`);
  if (!isRecord(body) || !Array.isArray(body["data"])) throw invalid();
  const data = body["data"].flatMap((item: unknown) => {
    if (!isRecord(item) || typeof item["id"] !== "string") return [];
    const context = item["context_length"];
    return [{ id: item["id"], context_length: typeof context === "number" ? context : null }];
  });
  return { listed: body["listed"] === true, data };
}

export async function addGatewayModel(id: string, model: GatewayModel): Promise<void> {
  await request(`/api/gateways/${id}/models`, jsonInit("POST", model));
}

export async function deleteGatewayModel(name: string): Promise<void> {
  await request(`/api/gateways/models/${encodeURIComponent(name)}`, { method: "DELETE" });
}

export async function checkGatewayModel(name: string): Promise<CheckResult> {
  const body = await json(`/api/gateways/models/${encodeURIComponent(name)}/check`, {
    method: "POST",
  });
  if (!isRecord(body)) throw invalid();
  const { reply, model } = body;
  return {
    reply: typeof reply === "string" ? reply : "",
    model: typeof model === "string" ? model : null,
  };
}
