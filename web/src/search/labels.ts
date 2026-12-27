/** Подписи находок: вид источника, время записи, раздел документа. */

import type { SearchHit, SearchKind } from "../api/types";
import { timecode } from "../record/context";

export const KIND_LABELS: Record<SearchKind, string> = {
  transcription: "Запись",
  document: "Документ",
  conversation: "Диалог",
};

/** `12:34–13:21`; с часом — `1:02:34–1:03:10`. */
export function timeRange(start: number, end: number): string {
  const long = end >= 3600;
  return `${timecode(start, long)}–${timecode(end, long)}`;
}

/** Путь заголовков документа без его названия; нет — `null`. */
export function section(hit: SearchHit): string | null {
  const head = `${hit.title} › `;
  return hit.kind === "document" && hit.caption.startsWith(head)
    ? hit.caption.slice(head.length)
    : null;
}

/** Текст находки; у документа — без решёток заголовков Markdown. */
export function snippet(hit: SearchHit): string {
  return hit.kind === "document" ? hit.text.replace(/^#{1,6}\s+/gm, "") : hit.text;
}
