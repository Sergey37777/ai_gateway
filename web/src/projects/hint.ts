/** Подсказка распознавания: своя и термины проекта. */

import { MAX_HINT } from "../transcribe/storedHint";

export interface CombinedHint {
  text: string;
  /** Что добавлено из проекта. */
  added: string[];
  /** Сколько терминов проекта не поместилось. */
  dropped: number;
}

function terms(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((term) => term.trim())
    .filter((term) => term !== "");
}

/** Своя подсказка важнее: термины проекта добавляются за ней, целиком и без повторов. */
export function combineHint(own: string, project: string): CombinedHint {
  let text = own.trim();
  const known = new Set(terms(text).map((term) => term.toLowerCase()));
  const added: string[] = [];
  let dropped = 0;
  for (const term of terms(project)) {
    const key = term.toLowerCase();
    if (known.has(key)) continue;
    known.add(key);
    const next = text === "" ? term : `${text}, ${term}`;
    if (next.length > MAX_HINT) {
      dropped += 1;
      continue;
    }
    text = next;
    added.push(term);
  }
  return { text, added, dropped };
}
