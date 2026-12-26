import { expect, test } from "vitest";
import type { Transcription } from "../api/types";
import { formatClock, formatTimestamp, toJson, toSrt, toTxt, toVtt } from "./exports";

// те же примеры, что tests/test_formatting.py
const RESULT: Transcription = {
  text: "Привет. Мир.",
  language: "russian",
  duration: 3661.5,
  segments: [
    { id: 0, start: 0, end: 1.5, text: " Привет." },
    { id: 1, start: 1.5, end: 3661.5, text: " Мир." },
  ],
  words: [],
  speakers: null,
  revision: 0,
  edited: false,
  raw: '{"text":"Привет. Мир."}',
};

test("formatTimestamp", () => {
  expect(formatTimestamp(3661.5, ",")).toBe("01:01:01,500");
  expect(formatTimestamp(0.0004, ".")).toBe("00:00:00.000");
  expect(formatTimestamp(1.9996, ",")).toBe("00:00:02,000");
});

test("formatClock", () => {
  expect(formatClock(3661.5)).toBe("01:01:01");
  expect(formatClock(59.9)).toBe("00:00:59");
});

test("srt", () => {
  expect(toSrt(RESULT)).toBe(
    "1\n00:00:00,000 --> 00:00:01,500\nПривет.\n\n2\n00:00:01,500 --> 01:01:01,500\nМир.\n",
  );
});

test("vtt", () => {
  expect(toVtt(RESULT)).toBe(
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nПривет.\n\n00:00:01.500 --> 01:01:01.500\nМир.\n",
  );
});

test("txt и json", () => {
  expect(toTxt(RESULT)).toBe("Привет. Мир.");
  expect(toJson(RESULT)).toBe('{"text":"Привет. Мир."}');
});

test("пустые сегменты", () => {
  const empty = { ...RESULT, text: "", segments: [] };
  expect(toSrt(empty)).toBe("");
  expect(toVtt(empty)).toBe("WEBVTT\n\n");
});

const DIARIZED: Transcription = {
  text: "Привет. Здравствуйте.",
  language: "ru",
  duration: 3,
  segments: [{ id: 0, start: 0, end: 3, text: " Привет. Здравствуйте." }],
  words: [
    { word: " Привет.", start: 0, end: 1 },
    { word: " Здравствуйте.", start: 1.5, end: 3 },
  ],
  speakers: {
    model: "m",
    turns: [
      { start: 0, end: 1.2, speaker: "S1" },
      { start: 1.4, end: 3, speaker: "S2" },
    ],
    names: { S1: "Иван" },
  },
  revision: 0,
  edited: false,
  raw: '{"text":"Привет. Здравствуйте.","speakers":{"names":{}}}',
};

test("экспорт с разметкой спикеров: реплики с именами", () => {
  expect(toTxt(DIARIZED)).toBe("Иван: Привет.\n\nСпикер 2: Здравствуйте.");
  expect(toSrt(DIARIZED)).toBe(
    "1\n00:00:00,000 --> 00:00:01,000\nИван: Привет.\n\n" +
      "2\n00:00:01,500 --> 00:00:03,000\nСпикер 2: Здравствуйте.\n",
  );
  expect(toVtt(DIARIZED)).toBe(
    "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n<v Иван>Привет.\n\n" +
      "00:00:01.500 --> 00:00:03.000\n<v Спикер 2>Здравствуйте.\n",
  );
  // json — ответ сервера с текущими именами
  const json: unknown = JSON.parse(toJson(DIARIZED));
  expect(json).toMatchObject({
    text: "Привет. Здравствуйте.",
    speakers: { names: { S1: "Иван" } },
  });
});

test("vtt: «>» в имени не ломает тег голоса", () => {
  const speakers = DIARIZED.speakers;
  if (speakers === null) throw new Error("нет разметки");
  const t = { ...DIARIZED, speakers: { ...speakers, names: { S1: "A>B" } } };
  expect(toVtt(t)).toContain("<v AB>Привет.");
});
