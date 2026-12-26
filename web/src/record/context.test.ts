import { expect, test } from "vitest";
import type { Transcription, Word } from "../api/types";
import { contextBudget, splitLines, timecode, transcriptLines } from "./context";

function record(overrides: Partial<Transcription> = {}): Transcription {
  return {
    text: "",
    language: "ru",
    duration: 600,
    segments: [],
    words: [],
    speakers: null,
    revision: 0,
    edited: false,
    raw: "{}",
    ...overrides,
  };
}

test("бюджет: окно без запаса, с нижней и верхней границей", () => {
  expect(contextBudget(32_768)).toBe(74_950);
  expect(contextBudget(16_384)).toBe(29_075);
  expect(contextBudget(4096)).toBe(4000);
  expect(contextBudget(262_144)).toBe(190_000);
});

test("таймкод: минуты, а от часа — часы", () => {
  expect(timecode(754.9, false)).toBe("12:34");
  expect(timecode(3599, false)).toBe("59:59");
  expect(timecode(3754, true)).toBe("1:02:34");
  expect(timecode(5, true)).toBe("0:00:05");
});

test("без разметки: сегменты склеиваются до 20 секунд", () => {
  const segments = [0, 10, 20, 30, 40].map((start, id) => ({
    id,
    start,
    end: start + 10,
    text: ` Фраза ${String(id)}.`,
  }));
  expect(transcriptLines(record({ segments }))).toEqual([
    "[00:00] Фраза 0. Фраза 1.",
    "[00:20] Фраза 2. Фраза 3.",
    "[00:40] Фраза 4.",
  ]);
  expect(transcriptLines(record({ segments: segments.slice(0, 1), duration: 4000 }))).toEqual([
    "[0:00:00] Фраза 0.",
  ]);
});

test("с разметкой: имена, склейка коротких и деление длинных реплик", () => {
  const words: Word[] = [
    { word: " Привет.", start: 0, end: 1 },
    // пауза, но тот же спикер
    { word: " Начнём?", start: 5, end: 6 },
    { word: " Да.", start: 7, end: 8 },
  ];
  // монолог на 100 секунд: предложение каждые 10
  for (let i = 0; i < 10; i += 1) {
    words.push({ word: ` слово${String(i)}`, start: 10 + i * 10, end: 15 + i * 10 });
    words.push({ word: " конец.", start: 15 + i * 10, end: 20 + i * 10 });
  }
  const lines = transcriptLines(
    record({
      words,
      speakers: {
        model: "m",
        turns: [
          { start: 0, end: 6.2, speaker: "S1" },
          { start: 6.8, end: 8.4, speaker: "S2" },
          { start: 9.8, end: 111, speaker: "S1" },
        ],
        names: { S1: "Иван" },
      },
    }),
  );
  expect(lines[0]).toBe("[00:00] Иван: Привет. Начнём?");
  expect(lines[1]).toBe("[00:07] Спикер 2: Да.");
  expect(lines[2]).toMatch(/^\[00:10\] Иван: слово0 конец\. слово1 конец\.$/);
  expect(lines[3]).toMatch(/^\[00:30\] Иван: слово2/);
  expect(lines).toHaveLength(7);
});

test("деление на части: по строкам, длинная строка режется, текст не теряется", () => {
  expect(splitLines(["аааа", "бб", "вввв"], 7)).toEqual(["аааа\nбб", "вввв"]);
  expect(splitLines(["а".repeat(10)], 4)).toEqual(["аааа", "аааа", "аа"]);
  expect(splitLines([], 5)).toEqual([]);
});
