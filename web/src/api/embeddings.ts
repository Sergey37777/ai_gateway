/** `/v1/embeddings`: векторы текстов — для сравнения по смыслу. */

import { ApiError } from "./errors";
import { jsonInit, request } from "./http";
import { isRecord } from "./json";

function isVector(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((part) => typeof part === "number");
}

/** Векторы в порядке текстов; сервер принимает до 256 текстов за раз. */
export async function embed(model: string, texts: readonly string[]): Promise<number[][]> {
  const response = await request("/v1/embeddings", jsonInit("POST", { model, input: texts }));
  const body: unknown = JSON.parse(await response.text());
  const data = isRecord(body) && Array.isArray(body["data"]) ? body["data"] : [];
  const vectors = data.map((item: unknown) => (isRecord(item) ? item["embedding"] : null));
  if (vectors.length !== texts.length || !vectors.every(isVector)) {
    throw new ApiError("Некорректный ответ сервера", null);
  }
  return vectors;
}
