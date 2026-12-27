/** Найденные фрагменты как контекст для модели: номера, подписи, бюджет окна (этап 11). */

import type { SearchHit } from "../api/types";
import { KIND_LABELS, section, timeRange } from "./labels";

/** Больше фрагментов — длиннее ответ и больше случайного, а лучшие находки — в начале. */
const MAX_SOURCES = 12;

const DATE = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", year: "numeric" });

/** «Запись «Планёрка», 12 декабря 2026 г., 12:34–13:21». */
function heading(hit: SearchHit): string {
  const parts = [`${KIND_LABELS[hit.kind]} «${hit.title}»`, DATE.format(new Date(hit.created_at))];
  if (hit.start !== null && hit.end !== null) parts.push(timeRange(hit.start, hit.end));
  const path = section(hit);
  if (path !== null)
    parts.push(hit.kind === "document" ? `раздел «${path}»` : `ответ на «${path}»`);
  return parts.join(", ");
}

/** Лучшие фрагменты, которые помещаются в `budget` знаков; первый — всегда. */
export function buildSources(
  hits: readonly SearchHit[],
  budget: number,
): { sources: SearchHit[]; context: string } {
  const sources: SearchHit[] = [];
  let context = "";
  for (const hit of hits.slice(0, MAX_SOURCES)) {
    const piece = `[${String(sources.length + 1)}] ${heading(hit)}\n${hit.text.trim()}`;
    const next = context === "" ? piece : `${context}\n\n${piece}`;
    if (sources.length > 0 && next.length > budget) break;
    sources.push(hit);
    context = next;
  }
  return { sources, context };
}
