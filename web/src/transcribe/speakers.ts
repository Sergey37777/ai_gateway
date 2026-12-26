/**
 * Разметка спикеров в результате: слово → спикер, реплики, имена и доли речи (этап 7).
 *
 * Сервер отдаёт реплики разметки (`turns`) отдельно от слов Whisper; совмещает их UI.
 * Слово получает спикера с наибольшим пересечением по времени; без пересечения — ближайшую
 * реплику в пределах `NEAR` секунд, иначе спикера предыдущего слова.
 */

import type { Segment, SpeakerData, SpeakerTurn, Transcription, Word } from "../api/types";

/** Пауза, после которой у того же спикера начинается новая реплика (секунды). */
export const UTTERANCE_PAUSE = 2;
/** Насколько далеко от слова ещё ищется реплика разметки (секунды). */
export const NEAR = 1;
/** Цветов спикеров в палитре; дальше — по кругу. */
export const SPEAKER_COLORS = 8;

export interface Utterance {
  speaker: string;
  start: number;
  end: number;
  /** Слова реплики; пусто, если у записи нет слов (реплика собрана из сегментов). */
  words: Word[];
  text: string;
  /** Индекс первого слова реплики в `Transcription.words` (этап 8: адрес правки). */
  from: number;
}

export interface SpeakerStat {
  label: string;
  seconds: number;
  /** Доля от суммарной речи всех спикеров, 0..1. */
  share: number;
}

/** Номер из метки `S3` → 3 (для «Спикер 3» и цвета); чужая метка — 0. */
function labelNumber(label: string): number {
  const match = /^S(\d+)$/.exec(label);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

export function speakerName(label: string, names: Readonly<Record<string, string>>): string {
  const name = names[label];
  if (name !== undefined && name !== "") return name;
  const number = labelNumber(label);
  return number > 0 ? `Спикер ${String(number)}` : label;
}

/** Индекс цвета 0..SPEAKER_COLORS-1. */
export function speakerColor(label: string): number {
  const number = labelNumber(label);
  return number > 0 ? (number - 1) % SPEAKER_COLORS : 0;
}

/** Метки по порядку первого появления. */
export function speakerLabels(data: SpeakerData): string[] {
  return [...new Set(data.turns.map((t) => t.speaker))];
}

function sortedTurns(turns: readonly SpeakerTurn[]): SpeakerTurn[] {
  return turns.toSorted((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * Спикер для каждого интервала (интервалы отсортированы по `start`). Окно реплик двигается
 * вместе с интервалами: проход линейный, а не «каждое слово × каждая реплика».
 */
export function assignSpeakers(
  items: readonly { start: number; end: number }[],
  turns: readonly SpeakerTurn[],
): (string | null)[] {
  const sorted = sortedTurns(turns);
  const result: (string | null)[] = [];
  let first = 0;
  let previous: string | null = null;
  for (const item of items) {
    while (first < sorted.length && (sorted[first]?.end ?? 0) < item.start - NEAR) {
      first += 1;
    }
    let best: string | null = null;
    let bestOverlap = 0;
    let nearest: string | null = null;
    let nearestGap = Infinity;
    // на шаг назад: длинная реплика могла закончиться позже следующей за ней короткой
    for (let i = Math.max(0, first - 1); i < sorted.length; i += 1) {
      const turn = sorted[i];
      if (turn === undefined || turn.start > item.end + NEAR) break;
      const overlap = Math.min(turn.end, item.end) - Math.max(turn.start, item.start);
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        best = turn.speaker;
      }
      const gap = Math.max(turn.start - item.end, item.start - turn.end, 0);
      if (gap < nearestGap) {
        nearestGap = gap;
        nearest = turn.speaker;
      }
    }
    const speaker: string | null = best ?? (nearestGap <= NEAR ? nearest : previous);
    result.push(speaker);
    if (speaker !== null) previous = speaker;
  }
  return result;
}

function joinWords(words: readonly Word[]): string {
  return words
    .map((w) => w.word)
    .join("")
    .trim();
}

function fromWords(words: readonly Word[], turns: readonly SpeakerTurn[]): Utterance[] {
  const speakers = assignSpeakers(words, turns);
  const result: Utterance[] = [];
  let current: Utterance | null = null;
  words.forEach((word, index) => {
    const speaker: string = speakers[index] ?? current?.speaker ?? "S1";
    if (
      current === null ||
      current.speaker !== speaker ||
      word.start - current.end > UTTERANCE_PAUSE
    ) {
      current = { speaker, start: word.start, end: word.end, words: [word], text: "", from: index };
      result.push(current);
    } else {
      current.words.push(word);
      current.end = Math.max(current.end, word.end);
    }
  });
  for (const utterance of result) utterance.text = joinWords(utterance.words);
  return result;
}

function fromSegments(segments: readonly Segment[], turns: readonly SpeakerTurn[]): Utterance[] {
  const speakers = assignSpeakers(segments, turns);
  const result: Utterance[] = [];
  let current: Utterance | null = null;
  segments.forEach((segment, index) => {
    const speaker: string = speakers[index] ?? current?.speaker ?? "S1";
    const text = segment.text.trim();
    if (
      current === null ||
      current.speaker !== speaker ||
      segment.start - current.end > UTTERANCE_PAUSE
    ) {
      current = { speaker, start: segment.start, end: segment.end, words: [], text, from: 0 };
      result.push(current);
    } else {
      current.end = Math.max(current.end, segment.end);
      current.text = `${current.text} ${text}`.trim();
    }
  });
  return result;
}

/** Реплики по спикерам: из слов, а у записей без слов — из сегментов. Без разметки — []. */
export function buildUtterances(t: Transcription): Utterance[] {
  if (t.speakers === null) return [];
  return t.words.length > 0
    ? fromWords(t.words, t.speakers.turns)
    : fromSegments(t.segments, t.speakers.turns);
}

/** Сколько говорил каждый спикер (по репликам разметки) и его доля. */
export function speakerStats(data: SpeakerData): SpeakerStat[] {
  const seconds = new Map<string, number>();
  for (const turn of data.turns) {
    seconds.set(
      turn.speaker,
      (seconds.get(turn.speaker) ?? 0) + Math.max(0, turn.end - turn.start),
    );
  }
  const total = [...seconds.values()].reduce((a, b) => a + b, 0);
  return speakerLabels(data).map((label) => {
    const value = seconds.get(label) ?? 0;
    return { label, seconds: value, share: total > 0 ? value / total : 0 };
  });
}
