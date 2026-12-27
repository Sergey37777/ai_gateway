import { afterEach, expect, test, vi } from "vitest";
import { hit, status } from "../search/fixtures";
import { getSearchStatus, searchArchive } from "./search";

function respond(body: unknown, code = 200) {
  const mock = vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status: code })),
  );
  vi.stubGlobal("fetch", mock);
  return mock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("searchArchive: запрос и разбор; чужой вид источника пропускается", async () => {
  const mock = respond({ mode: "hybrid", data: [hit(), { ...hit(), kind: "audio" }] });
  expect(await searchArchive({ query: "сроки", kinds: ["document"], limit: 5 })).toEqual({
    mode: "hybrid",
    data: [hit()],
  });
  const [url, init] = mock.mock.calls[0] ?? [];
  expect(url).toBe("/api/search");
  expect(init?.method).toBe("POST");
  expect(init?.body).toBe(JSON.stringify({ query: "сроки", kinds: ["document"], limit: 5 }));
});

test("searchArchive: непонятный ответ и ошибка сервера", async () => {
  respond({ data: [] });
  await expect(searchArchive({ query: "а" })).rejects.toThrow("Некорректный ответ сервера");
  respond({ error: { message: "БД недоступна", code: "database_unavailable" } }, 503);
  await expect(searchArchive({ query: "а" })).rejects.toMatchObject({ status: 503 });
});

test("getSearchStatus", async () => {
  const body = status({
    failed: [{ kind: "document", id: "d1", title: "Док", message: "слишком длинно" }],
  });
  respond(body);
  expect(await getSearchStatus()).toEqual(body);
});
