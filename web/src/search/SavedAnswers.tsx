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
  /** На странице есть находки: список свёрнут в строку, чтобы их не отодвигать. */
  compact: boolean;
}

/** Столько последних вопросов видно сразу. */
const RECENT = 5;

/** Прежние вопросы к архиву. */
export function SavedAnswers({ list, reloadKey, compact }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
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
  if (compact && !expanded) {
    return (
      <section aria-label="Прежние вопросы">
        <Toggle expanded={false} onToggle={setExpanded} />
      </section>
    );
  }
  const shown = all ? items : items.slice(0, RECENT);
  const hidden = items.length > shown.length;
  return (
    <section aria-label="Прежние вопросы">
      {compact ? (
        <Toggle expanded onToggle={setExpanded} />
      ) : (
        <h3 className="search-heading">Прежние вопросы</h3>
      )}
      <ul className="record-question-list">
        {shown.map((item) => (
          <li key={item.id}>
            <a className="record-question" href={searchHash(item.id)}>
              <span>{item.title}</span>
              <span className="muted small">{formatDate(item.updated_at, now)}</span>
            </a>
          </li>
        ))}
      </ul>
      {(hidden || next !== null) && (
        <button
          type="button"
          className="button-secondary"
          onClick={() => {
            setAll(true);
            if (!hidden && next !== null) load(next);
          }}
        >
          Показать ещё
        </button>
      )}
    </section>
  );
}

interface ToggleProps {
  expanded: boolean;
  onToggle: (expanded: boolean) => void;
}

function Toggle({ expanded, onToggle }: ToggleProps) {
  return (
    <h3 className="search-heading">
      <button
        type="button"
        className="search-toggle"
        aria-expanded={expanded}
        onClick={() => {
          onToggle(!expanded);
        }}
      >
        Прежние вопросы
      </button>
    </h3>
  );
}
