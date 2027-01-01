/** Клиент `/api/web`: поиск в интернете и его выключатель для агентов (этап 19). */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";
import type { WebSource } from "./types";

/** Найденная страница: в отличие от источника ответа — с текстом целиком. */
export type WebPage = WebSource;

const invalid = () => new ApiError("Некорректный ответ сервера", null);

/** Адрес станет ссылкой, поэтому только http(s). */
export function parseWebSource(value: unknown): WebSource | null {
  if (!isRecord(value)) return null;
  const { url, title, site, date, text, full } = value;
  if (
    typeof url !== "string" ||
    !/^https?:\/\//.test(url) ||
    typeof title !== "string" ||
    typeof site !== "string" ||
    (date !== null && typeof date !== "string") ||
    typeof text !== "string" ||
    typeof full !== "boolean"
  ) {
    return null;
  }
  return { url, title, site, date, text, full };
}

/** 1–2 запроса → до пяти страниц с текстом. */
export async function searchWeb(
  queries: readonly string[],
  signal: AbortSignal,
): Promise<WebPage[]> {
  const init = { ...jsonInit("POST", { queries }), signal };
  const data: unknown = JSON.parse(await (await request("/api/web/search", init)).text());
  if (!isRecord(data) || !Array.isArray(data["sources"])) throw invalid();
  return data["sources"].map(parseWebSource).filter((source) => source !== null);
}

async function allowed(init?: RequestInit): Promise<boolean> {
  const data: unknown = JSON.parse(await (await request("/api/web/agents", init)).text());
  if (!isRecord(data) || typeof data["allowed"] !== "boolean") throw invalid();
  return data["allowed"];
}

/** Открыт ли `search_web` агентам. */
export const getWebAccess = () => allowed();
export const setWebAccess = (value: boolean) => allowed(jsonInit("PUT", { allowed: value }));
