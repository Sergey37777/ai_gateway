import { expect, test } from "vitest";
import type { TranscriptionJob } from "../api/types";
import { dayLabel, formatDate, formatTime, statusLabel } from "./format";

const JOB: TranscriptionJob = {
  id: "1",
  status: "done",
  source: "ui",
  title: "a",
  filename: "a.wav",
  model: "m",
  language: "ru",
  duration: 10,
  progress: 1,
  queue_position: null,
  error: null,
  has_audio: true,
  retryable: false,
  created_at: "2026-11-04T18:02:00Z",
  started_at: null,
  finished_at: null,
  diarization: null,
};

test("formatDate: сегодня — только время, иначе дата и время", () => {
  const now = new Date(2026, 10, 4, 20, 0);
  expect(formatDate(new Date(2026, 10, 4, 18, 2).toISOString(), now)).toBe("18:02");
  expect(formatDate(new Date(2026, 10, 3, 9, 5).toISOString(), now)).toBe("3 нояб., 09:05");
});

test("formatDate: другой год — с годом (импортированные диалоги)", () => {
  const now = new Date(2026, 10, 4, 20, 0);
  expect(formatDate(new Date(2024, 2, 1, 13, 0).toISOString(), now)).toBe("1 мар. 2024 г., 13:00");
});

test("statusLabel по статусам", () => {
  expect(statusLabel({ ...JOB, status: "queued", queue_position: 2 })).toBe("В очереди: 2-я");
  expect(statusLabel({ ...JOB, status: "queued", queue_position: null })).toBe("В очереди");
  expect(statusLabel({ ...JOB, status: "running", progress: 0.42 })).toBe("Распознаётся — 42%");
  expect(statusLabel({ ...JOB, status: "running", progress: null })).toBe("Распознаётся");
  expect(statusLabel(JOB)).toBe("Готово");
  expect(statusLabel({ ...JOB, status: "failed" })).toBe("Ошибка");
  expect(statusLabel({ ...JOB, status: "cancelled" })).toBe("Отменено");
});

test("dayLabel: сегодня, вчера, дата; год — только чужой", () => {
  const now = new Date(2027, 0, 1, 0, 30);
  const label = (...at: [number, number, number, number]) =>
    dayLabel(new Date(...at).toISOString(), now);
  expect(label(2027, 0, 1, 0)).toBe("Сегодня");
  expect(label(2026, 11, 31, 23)).toBe("Вчера");
  expect(label(2026, 11, 30, 12)).toBe("30 декабря 2026 г.");
  expect(dayLabel(new Date(2026, 10, 4).toISOString(), new Date(2026, 11, 1))).toBe("4 ноября");
  expect(formatTime(new Date(2026, 10, 4, 9, 5).toISOString())).toBe("09:05");
});
