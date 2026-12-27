import { afterEach, expect, test, vi } from "vitest";
import { getModelDetails, listModels, parseGpu, searchCatalog } from "./models";

function stub(body: unknown) {
  const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body))));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

test("parseGpu: карта, её отсутствие, мусор", () => {
  const rest = { baseline_mb: 100, baseline_known: true, whisper_mb: 2300 };
  const gpu = { name: "RTX", total_mb: 16303, used_mb: 2300 };
  expect(parseGpu({ gpu, ...rest })).toEqual({ gpu, ...rest });
  expect(parseGpu({ gpu: null, ...rest })).toEqual({ gpu: null, ...rest });
  expect(parseGpu({ gpu: { name: 1 }, ...rest })).toBeNull();
  expect(parseGpu({})).toBeNull();
});

test("каталог: параметры запроса, битые строки отбрасываются", async () => {
  const fetchMock = stub({ data: [{ source: "hf.co/a/b", title: "a/b", gated: false }, { x: 1 }] });
  const items = await searchCatalog({ q: "qwen 3", everyone: true });
  expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/catalog?q=qwen+3&all=true");
  expect(items).toEqual([
    {
      source: "hf.co/a/b",
      title: "a/b",
      downloads: 0,
      likes: 0,
      context_length: null,
      gated: false,
    },
  ]);
});

test("устройство модели и список: неизвестная стадия и лишние поля не ломают разбор", async () => {
  const fetchMock = stub({ source: "s", variants: [{ tag: "x" }], context: [], extra: 1 });
  expect((await getModelDetails("hf.co/a/b")).variants).toEqual([]);
  expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/catalog/model?source=hf.co%2Fa%2Fb");
  stub({ data: [], installs: [{ name: "a", source: "s", stage: "новая" }], ollama: [] });
  expect(await listModels()).toEqual({ data: [], installs: [], ollama: [] });
});
