import { useCallback, useEffect, useRef, useState } from "react";
import type { listConversations } from "../api/conversations";
import { userMessage } from "../api/errors";
import type { ConversationItem } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatDate } from "../history/format";
import { searchHash } from "../route";

interface Props {
  list: typeof listConversations;
  /** Меняется — список перечитывается. */
  reloadKey: number;
}

/** Прежние вопросы к архиву. */
export function SavedAnswers({ list, reloadKey }: Props) {
  const [items, setItems] = useState<ConversationItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const requestRef = useRef(0);

  const load = useCallback(
    (before?: string) => {
      const request = ++requestRef.current;
      list({ search: true, ...(before !== undefined && { before }) }).then(
        (page) => {
          if (request !== requestRef.current) return;
          setError(null);
          setItems((current) => (before === undefined ? page.data : [...current, ...page.data]));
          setNext(page.next);
        },
        (e: unknown) => {
          if (request === requestRef.current) setError(userMessage(e));
        },
      );
    },
    [list],
  );
  useEffect(() => {
    load();
  }, [load]);
  // reloadKey — сигнал «перечитай»: важна смена значения, не само значение
  const reloadRef = useRef(reloadKey);
  useEffect(() => {
    if (reloadRef.current === reloadKey) return;
    reloadRef.current = reloadKey;
    load();
  }, [load, reloadKey]);

  if (error !== null) {
    return (
      <ErrorBanner
        message={error}
        onRetry={() => {
          load();
        }}
      />
    );
  }
  if (items.length === 0) return null;
  return (
    <section aria-label="Прежние вопросы">
      <h3 className="search-heading">Прежние вопросы</h3>
      <ul className="record-question-list">
        {items.map((item) => (
          <li key={item.id}>
            <a className="record-question" href={searchHash(item.id)}>
              <span>{item.title}</span>
              <span className="muted small">{formatDate(item.updated_at, now)}</span>
            </a>
          </li>
        ))}
      </ul>
      {next !== null && (
        <button
          type="button"
          className="button-secondary"
          onClick={() => {
            load(next);
          }}
        >
          Показать ещё
        </button>
      )}
    </section>
  );
}
