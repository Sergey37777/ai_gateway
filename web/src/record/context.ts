/** Расшифровка записи как контекст для модели: строки с таймкодами, бюджет, деление (этап 9). */

import type { Transcription } from "../api/types";
import { buildUtterances, speakerName } from "../transcribe/speakers";

/** Токенов на вопрос, ответ и уточнения; остальное окно — под расшифровку. */
const RESERVED_TOKENS = 6000;
/** Замер gemma4 на русском тексте с таймкодами — 3,4; запас на имена, числа и другие языки. */
export const CHARS_PER_TOKEN = 2.8;
const MIN_BUDGET = 4000;
/** Предел `context` на сервере — 200 000. */
const MAX_BUDGET = 190_000;
/** Окно чат-модели, если шлюз его не сообщил. */
export const DEFAULT_WINDOW = 16_384;

/**
 * Шаг таймкодов — около 20 секунд: чаще — дорого (таймкод ~8 токенов), реже — модель ссылается на
 * начало длинной реплики, и перемотка промахивается.
 */
const JOIN_SECONDS = 20;
const SPLIT_SECONDS = 20;
const HARD_SPLIT_SECONDS = 40;

interface Line {
  start: number;
  end: number;
  name: string | null;
  text: string;
}

/** Сколько знаков расшифровки помещается в окно модели. */
export function contextBudget(window: number): number {
  const chars = Math.floor((window - RESERVED_TOKENS) * CHARS_PER_TOKEN);
  return Math.min(MAX_BUDGET, Math.max(MIN_BUDGET, chars));
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** `12:34`, а в записи от часа — `1:02:34`. */
export function timecode(seconds: number, long: boolean): string {
  const total = Math.max(0, Math.floor(seconds));
  const tail = pad(total % 60);
  return long
    ? `${String(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${tail}`
    : `${pad(Math.floor(total / 60))}:${tail}`;
}

function pieces(t: Transcription): Line[] {
  if (t.speakers === null) {
    return t.segments.map((s) => ({
      start: s.start,
      end: s.end,
      name: null,
      text: s.text.trim(),
    }));
  }
  const { names } = t.speakers;
  return buildUtterances(t).flatMap((utterance) => {
    const name = speakerName(utterance.speaker, names);
    const { start, end, text, words } = utterance;
    if (words.length === 0 || end - start <= SPLIT_SECONDS) return [{ start, end, name, text }];
    const parts: Line[] = [];
    let current: Line | null = null;
    for (const word of words) {
      if (current === null) {
        current = { start: word.start, end: word.end, name, text: word.word };
        parts.push(current);
      } else {
        current.end = word.end;
        current.text += word.word;
      }
      const length = current.end - current.start;
      const sentence = /[.!?…]$/.test(word.word);
      if ((length >= SPLIT_SECONDS && sentence) || length >= HARD_SPLIT_SECONDS) current = null;
    }
    return parts;
  });
}

/** Строки `[12:34] Имя: текст`; без разметки спикеров — без имени. */
export function transcriptLines(t: Transcription): string[] {
  const joined: Line[] = [];
  for (const piece of pieces(t)) {
    if (piece.text.trim() === "") continue;
    const last = joined.at(-1);
    if (last !== undefined && last.name === piece.name && piece.end - last.start <= JOIN_SECONDS) {
      last.end = piece.end;
      last.text = `${last.text.trim()} ${piece.text.trim()}`;
    } else {
      joined.push({ ...piece });
    }
  }
  const long = t.duration >= 3600;
  return joined.map(({ start, name, text }) => {
    const said = name === null ? text.trim() : `${name}: ${text.trim()}`;
    return `[${timecode(start, long)}] ${said}`;
  });
}

/** Части не длиннее `limit` знаков; строка длиннее предела режется. */
export function splitLines(lines: readonly string[], limit: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const line of lines) {
    for (let at = 0; at < line.length; at += limit) {
      const piece = line.slice(at, at + limit);
      if (current !== "" && current.length + 1 + piece.length > limit) {
        parts.push(current);
        current = "";
      }
      current = current === "" ? piece : `${current}\n${piece}`;
    }
  }
  if (current !== "") parts.push(current);
  return parts;
}
