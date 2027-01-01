/** Подписи находок: вид источника, время записи, раздел документа. */

import type { SearchHit, SearchKind } from "../api/types";
import { timecode } from "../record/context";

export const KIND_LABELS: Record<SearchKind, string> = {
  transcription: "Запись",
  document: "Документ",
  conversation: "Диалог",
  knowledge: "Решение",
};

/** `12:34–13:21`; с часом — `1:02:34–1:03:10`. */
export function timeRange(start: number, end: number): string {
  const long = end >= 3600;
  return `${timecode(start, long)}–${timecode(end, long)}`;
}

/** Подпись без названия: путь заголовков документа или вопрос, на который отвечает сообщение. */
export function section(hit: SearchHit): string | null {
  const head = `${hit.title} › `;
  return hit.caption.startsWith(head) ? hit.caption.slice(head.length) : null;
}

/** Текст находки; у документа и страницы — без решёток заголовков Markdown. */
export function snippet(hit: SearchHit): string {
  const markdown = hit.kind === "document" || hit.kind === "knowledge";
  return markdown ? hit.text.replace(/^#{1,6}\s+/gm, "") : hit.text;
}
