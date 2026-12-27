/** Тестовые находки поиска. */

import type { SearchHit, SearchStatus } from "../api/types";

export function hit(overrides: Partial<SearchHit> = {}): SearchHit {
  return {
    kind: "transcription",
    id: "r1",
    title: "Планёрка",
    caption: "Планёрка",
    created_at: "2026-12-12T10:00:00Z",
    text: "Анна: выкатываемся в конце марта",
    score: 0.03,
    start: 754.2,
    end: 801,
    speakers: ["Анна", "Пётр"],
    char_start: null,
    char_end: null,
    message: null,
    ...overrides,
  };
}

export const DOCUMENT_HIT = hit({
  kind: "document",
  id: "d1",
  title: "План релиза",
  caption: "План релиза › План › Сроки",
  text: "## Сроки\n\nЗапуск перенесён",
  start: null,
  end: null,
  speakers: [],
  char_start: 120,
  char_end: 400,
});

export const DIALOG_HIT = hit({
  kind: "conversation",
  id: "c1",
  title: "Про релиз",
  caption: "Про релиз › Когда релиз?",
  text: "В марте",
  start: null,
  end: null,
  speakers: [],
  message: 1,
});

export function status(overrides: Partial<SearchStatus> = {}): SearchStatus {
  return {
    enabled: true,
    available: true,
    model: "embeddinggemma",
    total: 96,
    indexed: 96,
    failed: [],
    ...overrides,
  };
}
