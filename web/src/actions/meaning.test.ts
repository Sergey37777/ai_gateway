import { expect, test, vi } from "vitest";
import { createCompare } from "./meaning";

const VECTORS: Record<string, number[]> = { а: [1, 0], б: [0.8, 0.6], в: [0, 2] };

function embedder() {
  return vi.fn<(texts: string[]) => Promise<number[][]>>((texts) =>
    Promise.resolve(texts.map((text) => VECTORS[text] ?? [0, 0])),
  );
}

test("близкие по смыслу пары — в любом порядке; одно и то же второй раз не считается", async () => {
  const embed = embedder();
  const compare = createCompare(embed);
  const alike = await compare([
    ["а", "б"],
    ["а", "в"],
    ["а", "пусто"],
  ]);
  expect([alike("а", "б"), alike("б", "а"), alike("а", "в"), alike("а", "пусто")]).toEqual([
    true,
    true,
    false,
    false,
  ]);
  // об этой паре не спрашивали
  expect(alike("б", "в")).toBe(false);
  await compare([["б", "в"]]);
  expect(embed).toHaveBeenCalledTimes(1);
});

test("нет модели или она не ответила — сравнения по смыслу просто нет", async () => {
  const broken = createCompare(() => Promise.reject(new Error("нет связи")));
  expect((await broken([["а", "б"]]))("а", "б")).toBe(false);
  const none = createCompare(null);
  expect((await none([["а", "б"]]))("а", "б")).toBe(false);
});

test("большой список делится на запросы по силам серверу", async () => {
  const embed = vi.fn<(texts: string[]) => Promise<number[][]>>((texts) =>
    Promise.resolve(texts.map(() => [1])),
  );
  const pairs = Array.from({ length: 300 }, (_, n) => ["а", String(n)] as const);
  const alike = await createCompare(embed)(pairs);
  expect(alike("а", "299")).toBe(true);
  expect(embed.mock.calls.every(([texts]) => texts.length <= 256)).toBe(true);
});
