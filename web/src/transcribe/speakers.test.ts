import { expect, test } from "vitest";
import type { SpeakerData, Transcription, Word } from "../api/types";
import examples from "../../../tests/fixtures/utterances.json";
import {
  assignSpeakers,
  buildUtterances,
  speakerColor,
  speakerLabels,
  speakerName,
  speakerStats,
} from "./speakers";

function word(text: string, start: number, end: number): Word {
  return { word: text, start, end };
}

const SPEAKERS: SpeakerData = {
  model: "m",
  turns: [
    { start: 0, end: 2, speaker: "S1" },
    { start: 2, end: 4, speaker: "S2" },
    { start: 3.5, end: 6, speaker: "S1" },
  ],
  names: { S2: "Мария" },
};

function transcription(overrides: Partial<Transcription> = {}): Transcription {
  return {
    text: "",
    language: "ru",
    duration: 10,
    segments: [],
    words: [],
    speakers: SPEAKERS,
    revision: 0,
    edited: false,
    raw: "{}",
    ...overrides,
  };
}

test("слово — спикеру с наибольшим пересечением", () => {
  const words = [word(" a", 0.1, 0.5), word(" b", 1.8, 2.6), word(" c", 3.6, 3.9)];
  // b: S1 0,2 с, S2 0,6 с; c: S2 0,3 с, S1 0,3 с — первый с наибольшим (S2 раньше)
  expect(assignSpeakers(words, SPEAKERS.turns)).toEqual(["S1", "S2", "S2"]);
});

test("без пересечения: ближайшая реплика до 1 с, иначе предыдущий спикер", () => {
  const turns = [
    { start: 0, end: 1, speaker: "S1" },
    { start: 10, end: 11, speaker: "S2" },
  ];
  const words = [word(" a", 1.5, 1.8), word(" b", 5, 5.5), word(" c", 9.2, 9.5)];
  expect(assignSpeakers(words, turns)).toEqual(["S1", "S1", "S2"]);
  expect(assignSpeakers([word(" x", 50, 51)], [])).toEqual([null]);
});

test("реплики: смена спикера и длинная пауза", () => {
  const words = [
    word(" Привет", 0, 0.5),
    word(" всем.", 0.5, 1),
    word(" Здравствуйте.", 2.2, 3),
    word(" Итак,", 4.2, 4.6),
    word(" начнём.", 4.6, 5),
  ];
  const turns = [
    { start: 0, end: 1.1, speaker: "S1" },
    { start: 2, end: 3.1, speaker: "S2" },
    { start: 4, end: 20, speaker: "S1" },
  ];
  const t = transcription({ words, speakers: { model: "m", turns, names: {} } });
  expect(buildUtterances(t).map((u) => [u.speaker, u.text, u.start, u.end])).toEqual([
    ["S1", "Привет всем.", 0, 1],
    ["S2", "Здравствуйте.", 2.2, 3],
    ["S1", "Итак, начнём.", 4.2, 5],
  ]);
  const paused = transcription({
    words: [word(" a", 0, 1), word(" b", 4, 5)],
    speakers: { model: "m", turns: [{ start: 0, end: 5, speaker: "S1" }], names: {} },
  });
  expect(buildUtterances(paused)).toHaveLength(2);
});

test("реплики из сегментов, если слов нет", () => {
  const t = transcription({
    segments: [
      { id: 0, start: 0, end: 1.5, text: " Раз." },
      { id: 1, start: 1.6, end: 1.9, text: " Два." },
      { id: 2, start: 2.5, end: 4, text: " Три." },
    ],
  });
  expect(buildUtterances(t).map((u) => [u.speaker, u.text])).toEqual([
    ["S1", "Раз. Два."],
    ["S2", "Три."],
  ]);
  expect(buildUtterances(transcription({ speakers: null }))).toEqual([]);
});

test("имена, цвета, метки и доли", () => {
  expect(speakerName("S2", SPEAKERS.names)).toBe("Мария");
  expect(speakerName("S1", SPEAKERS.names)).toBe("Спикер 1");
  expect(speakerName("X", {})).toBe("X");
  expect([speakerColor("S1"), speakerColor("S8"), speakerColor("S9")]).toEqual([0, 7, 0]);
  expect(speakerLabels(SPEAKERS)).toEqual(["S1", "S2"]);
  const stats = speakerStats(SPEAKERS);
  expect(stats.map((s) => [s.label, s.seconds])).toEqual([
    ["S1", 4.5],
    ["S2", 2],
  ]);
  expect(stats[0]?.share).toBeCloseTo(4.5 / 6.5);
});

function span(row: (string | number)[]) {
  return { start: Number(row[0]), end: Number(row[1]) };
}

// те же примеры проверяет pytest: поиск делит записи на реплики на сервере (этап 11)
test.each(examples)("общий пример: $name", ({ turns, words, segments, expected }) => {
  const t = transcription({
    words: words.map((w) => word(String(w[0]), Number(w[1]), Number(w[2]))),
    segments: segments.map((s, id) => ({ id, text: String(s[0]), ...span(s.slice(1)) })),
    speakers: {
      model: "m",
      turns: turns.map((turn) => ({ ...span(turn), speaker: String(turn[2]) })),
      names: {},
    },
  });
  expect(buildUtterances(t).map((u) => [u.speaker, u.text, u.start, u.end])).toEqual(expected);
});
