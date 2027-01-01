import { afterEach, expect, test, vi } from "vitest";
import { embed } from "./embeddings";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(Response.json(body)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("векторы — в порядке текстов", async () => {
  const fetch = answer({ data: [{ embedding: [1, 2] }, { embedding: [3, 4] }] });
  await expect(embed("m", ["а", "б"])).resolves.toEqual([
    [1, 2],
    [3, 4],
  ]);
  const [url, init] = fetch.mock.calls[0] ?? [];
  expect(url).toBe("/v1/embeddings");
  expect(init?.body).toBe('{"model":"m","input":["а","б"]}');
});

test.each([{}, { data: [] }, { data: [{ embedding: "base64" }] }])(
  "не то — ошибка, а не пустой вектор: %j",
  async (body) => {
    answer(body);
    await expect(embed("m", ["а"])).rejects.toThrow("Некорректный ответ сервера");
  },
);
