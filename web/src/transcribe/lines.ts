/** Адрес правимой строки расшифровки (этап 8) и его пересчёт после чужой правки. */

import type { EditTarget } from "../api/types";

export interface EditableLine {
  target: EditTarget;
  start: number;
  text: string;
}

/** Ключ строки: одинаков у «Реплик» и «Сегментов», если это одни и те же слова. */
export function targetKey(target: EditTarget): string {
  return "words" in target
    ? `w${String(target.words[0])}-${String(target.words[1])}`
    : `s${String(target.segment)}`;
}

/** Индекс первого слова каждой группы. */
export function wordOffsets(groups: readonly (readonly unknown[])[]): number[] {
  let next = 0;
  return groups.map((group) => {
    const offset = next;
    next += group.length;
    return offset;
  });
}

/** Адрес строки после правки `edited`, изменившей число слов на `delta`. */
export function shiftTarget(target: EditTarget, edited: EditTarget, delta: number): EditTarget {
  if (!("words" in target) || !("words" in edited)) return target;
  const [from, to] = target.words;
  return from >= edited.words[1] ? { words: [from + delta, to + delta] } : target;
}

/** Адрес самой исправленной строки: слов в ней стало на `delta` больше. */
export function resizeTarget(target: EditTarget, delta: number): EditTarget {
  return "words" in target ? { words: [target.words[0], target.words[1] + delta] } : target;
}
