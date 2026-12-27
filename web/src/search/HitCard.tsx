import type { SearchHit } from "../api/types";
import { formatDate } from "../history/format";
import { hitHash } from "../route";
import { KIND_LABELS, section, snippet, timeRange } from "./labels";

/** Найденный фрагмент: ссылка на минуту записи, раздел документа или сообщение диалога. */
export function HitCard({ hit, now }: { hit: SearchHit; now: Date }) {
  const path = section(hit);
  return (
    <a className="history-item" href={hitHash(hit)}>
      <span className="history-title">{hit.title}</span>
      <span className="history-status">{KIND_LABELS[hit.kind]}</span>
      <span className="history-meta">
        {hit.start !== null && hit.end !== null && (
          <span className="tabular search-time">{timeRange(hit.start, hit.end)}</span>
        )}
        {path !== null && <span>{path}</span>}
        {hit.speakers.length > 0 && <span>{hit.speakers.join(", ")}</span>}
        <span>{formatDate(hit.created_at, now)}</span>
      </span>
      <span className="history-snippet search-snippet">{snippet(hit)}</span>
    </a>
  );
}
