/** Разбор ответа распознавания `verbose_json` (история: `/api/transcriptions/{id}/result`). */

import { isRecord } from "./json";
import type { Segment, SpeakerData, SpeakerTurn, Transcription, Word } from "./types";

export function parseSegment(value: unknown): Segment | null {
  if (!isRecord(value)) return null;
  const { id, start, end, text } = value;
  if (
    typeof id !== "number" ||
    typeof start !== "number" ||
    typeof end !== "number" ||
    typeof text !== "string"
  ) {
    return null;
  }
  return { id, start, end, text };
}

function parseWord(value: unknown): Word | null {
  if (!isRecord(value)) return null;
  const { word, start, end } = value;
  if (typeof word !== "string" || typeof start !== "number" || typeof end !== "number") {
    return null;
  }
  return { word, start, end };
}

function parseTurn(value: unknown): SpeakerTurn | null {
  if (!isRecord(value)) return null;
  const { start, end, speaker } = value;
  if (typeof start !== "number" || typeof end !== "number" || typeof speaker !== "string") {
    return null;
  }
  return { start, end, speaker };
}

/** Разметка спикеров (`speakers` в `verbose_json` и ответ `PATCH …/speakers`). */
export function parseSpeakers(value: unknown): SpeakerData | null {
  if (!isRecord(value) || !Array.isArray(value["turns"])) return null;
  const names: Record<string, string> = {};
  const rawNames = value["names"];
  if (isRecord(rawNames)) {
    for (const [label, name] of Object.entries(rawNames)) {
      if (typeof name === "string") names[label] = name;
    }
  }
  return {
    model: typeof value["model"] === "string" ? value["model"] : "",
    turns: value["turns"].map(parseTurn).filter((t): t is SpeakerTurn => t !== null),
    names,
  };
}

/** Тело `verbose_json` → `Transcription` (`raw` — для скачивания json). */
export function parseTranscription(raw: string): Transcription {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || typeof data["text"] !== "string") {
    throw new Error("Некорректный ответ сервера распознавания");
  }
  const segments = Array.isArray(data["segments"]) ? data["segments"] : [];
  const words = Array.isArray(data["words"]) ? data["words"] : [];
  return {
    text: data["text"],
    language: typeof data["language"] === "string" ? data["language"] : "",
    duration: typeof data["duration"] === "number" ? data["duration"] : 0,
    segments: segments.map(parseSegment).filter((s): s is Segment => s !== null),
    words: words.map(parseWord).filter((w): w is Word => w !== null),
    speakers: parseSpeakers(data["speakers"]),
    revision: typeof data["revision"] === "number" ? data["revision"] : 0,
    edited: data["edited"] === true,
    raw,
  };
}
