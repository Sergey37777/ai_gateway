/**
 * Экспорт результата в txt / srt / vtt / json; таймкоды — как в серверном formatting.py.
 * С разметкой спикеров (этап 7) txt/srt/vtt идут по репликам с именами.
 */

import type { Transcription } from "../api/types";
import { buildUtterances, speakerName, type Utterance } from "./speakers";

export const EXPORT_FORMATS = ["txt", "srt", "vtt", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** `ЧЧ:ММ:СС{marker}ммм` с округлением до ближайшей миллисекунды. */
export function formatTimestamp(seconds: number, marker: "," | "."): string {
  const totalMs = Math.round(seconds * 1000);
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${marker}${pad(ms, 3)}`;
}

/** `ЧЧ:ММ:СС` (секунды отбрасываются вниз) — для списка сегментов. */
export function formatClock(seconds: number): string {
  const total = Math.floor(seconds);
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

/** Реплики с именами спикеров; без разметки — `null`. */
function utterances(
  t: Transcription,
): { list: Utterance[]; name: (label: string) => string } | null {
  if (t.speakers === null) return null;
  const names = t.speakers.names;
  return { list: buildUtterances(t), name: (label) => speakerName(label, names) };
}

/** Текст с разметкой: абзацы «Имя: реплика». */
export function speakerText(t: Transcription): string | null {
  const u = utterances(t);
  return u === null ? null : u.list.map((x) => `${u.name(x.speaker)}: ${x.text}`).join("\n\n");
}

export function toTxt(t: Transcription): string {
  return speakerText(t) ?? t.text;
}

interface Cue {
  start: number;
  end: number;
  text: string;
}

function cues(t: Transcription, voice: (name: string, text: string) => string): Cue[] {
  const u = utterances(t);
  if (u === null)
    return t.segments.map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }));
  return u.list.map((x) => ({
    start: x.start,
    end: x.end,
    text: voice(u.name(x.speaker), x.text),
  }));
}

export function toSrt(t: Transcription): string {
  return cues(t, (name, text) => `${name}: ${text}`)
    .map(
      (c, i) =>
        `${String(i + 1)}\n${formatTimestamp(c.start, ",")} --> ${formatTimestamp(c.end, ",")}\n${c.text}\n`,
    )
    .join("\n");
}

export function toVtt(t: Transcription): string {
  // тег голоса WebVTT: имя без «>» (оно закрывает тег)
  const blocks = cues(t, (name, text) => `<v ${name.replaceAll(">", "")}>${text}`).map(
    (c) => `${formatTimestamp(c.start, ".")} --> ${formatTimestamp(c.end, ".")}\n${c.text}\n`,
  );
  return "WEBVTT\n\n" + blocks.join("\n");
}

/** Ответ сервера как есть; имена спикеров — текущие (их могли поменять после загрузки). */
export function toJson(t: Transcription): string {
  if (t.speakers === null) return t.raw;
  const data: unknown = JSON.parse(t.raw);
  if (typeof data !== "object" || data === null) return t.raw;
  return JSON.stringify({ ...data, speakers: t.speakers });
}

export const EXPORTERS: Record<ExportFormat, (t: Transcription) => string> = {
  txt: toTxt,
  srt: toSrt,
  vtt: toVtt,
  json: toJson,
};
