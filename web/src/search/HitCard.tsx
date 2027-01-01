import type { SearchHit } from "../api/types";
import { formatDate } from "../history/format";
import { hitHash } from "../route";
import { KIND_LABELS, section, snippet, timeRange } from "./labels";

interface Props {
  hit: SearchHit;
  now: Date;
  /** Номер фрагмента в ответе модели. */
  number?: number;
  /** Источника больше нет: осталась цитата, переходить некуда. */
  deleted?: boolean;
}

/** Найденный фрагмент: ссылка на минуту записи, раздел документа или сообщение диалога. */
export function HitCard({ hit, now, number, deleted = false }: Props) {
  const path = hit.kind === "document" || hit.kind === "knowledge" ? section(hit) : null;
  const content = (
    <>
      <span className="history-title">
        {number !== undefined && <span className="search-number tabular">[{number}] </span>}
        {hit.title}
      </span>
      <span className="history-status">{deleted ? "источник удалён" : KIND_LABELS[hit.kind]}</span>
      <span className="history-meta">
        {hit.start !== null && hit.end !== null && (
          <span className="tabular search-time">{timeRange(hit.start, hit.end)}</span>
        )}
        {path !== null && <span>{path}</span>}
        {hit.speakers.length > 0 && <span>{hit.speakers.join(", ")}</span>}
        <span>{formatDate(hit.created_at, now)}</span>
      </span>
      <span className="history-snippet search-snippet">{snippet(hit)}</span>
    </>
  );
  return deleted ? (
    <div className="history-item search-deleted">{content}</div>
  ) : (
    <a className="history-item" href={hitHash(hit)}>
      {content}
    </a>
  );
}
