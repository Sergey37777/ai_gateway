import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { userMessage } from "../api/errors";
import * as searchApi from "../api/search";
import type { SearchKind, SearchResult, SearchStatus } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { usePolling } from "../history/poll";
import { HitCard } from "./HitCard";
import { IndexState } from "./IndexState";

type Deps = Pick<typeof searchApi, "searchArchive" | "getSearchStatus">;

interface Props {
  /** Вкладка показана: скрытая сервер не опрашивает, но находки помнит. */
  visible: boolean;
  /** Подмена API в тестах. */
  deps?: Partial<Deps>;
}

const FILTERS: { kind: SearchKind | null; label: string }[] = [
  { kind: null, label: "Всё" },
  { kind: "transcription", label: "Записи" },
  { kind: "document", label: "Документы" },
  { kind: "conversation", label: "Диалоги" },
];
const POLL_INTERVAL = 10_000;
/** Предел запроса на сервере. */
const MAX_QUERY = 1000;

type Found = SearchResult & { query: string };

/** Поиск по записям, документам и диалогам: своими словами или точным словом (этап 11). */
export function SearchScreen({ visible, deps }: Props) {
  const [api] = useState<Deps>(() => ({ ...searchApi, ...deps }));
  const [input, setInput] = useState("");
  const [kind, setKind] = useState<SearchKind | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [now] = useState(() => new Date());
  // ответ прежнего запроса не должен затереть новый
  const requestRef = useRef(0);

  const loadStatus = useCallback(
    () =>
      api.getSearchStatus().then(setStatus, () => {
        // состояние индекса — подсказка: о недоступном сервере скажет сам поиск
      }),
    [api],
  );
  useEffect(() => {
    if (visible) void loadStatus();
  }, [visible, loadStatus]);
  usePolling(
    loadStatus,
    POLL_INTERVAL,
    visible && status !== null && status.indexed < status.total,
  );

  const search = (query: string, where: SearchKind | null) => {
    const request = ++requestRef.current;
    setAsked(query);
    setBusy(true);
    setError(null);
    api.searchArchive({ query, ...(where !== null && { kinds: [where] }) }).then(
      (result) => {
        if (request !== requestRef.current) return;
        setBusy(false);
        setFound({ ...result, query });
      },
      (e: unknown) => {
        if (request !== requestRef.current) return;
        setBusy(false);
        setFound(null);
        setError(userMessage(e));
      },
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = input.trim();
    if (query !== "") search(query, kind);
  };

  // модель настроена и отвечала, а этот запрос обработать не смогла (или векторы ещё считаются)
  const wordsOnly =
    found?.mode === "words" &&
    status !== null &&
    status.enabled &&
    status.available &&
    status.indexed > 0;

  return (
    <div className="history search">
      <form className="search-form" onSubmit={submit}>
        <div className="history-search">
          <input
            type="search"
            aria-label="Что найти"
            placeholder="Где мы обсуждали сроки запуска?"
            maxLength={MAX_QUERY}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
            }}
          />
        </div>
        <button type="submit" disabled={input.trim() === ""}>
          Найти
        </button>
      </form>
      <div className="search-bar">
        <fieldset className="search-filter">
          <legend className="visually-hidden">Где искать</legend>
          {FILTERS.map((option) => (
            <label key={option.label}>
              <input
                type="radio"
                name="search-kind"
                checked={kind === option.kind}
                onChange={() => {
                  setKind(option.kind);
                  if (asked !== null) search(asked, option.kind);
                }}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        {status !== null && <IndexState status={status} />}
      </div>

      {error !== null && asked !== null && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            search(asked, kind);
          }}
        />
      )}
      {wordsOnly && (
        <p className="muted small">Модель поиска не ответила — искал только по словам.</p>
      )}
      <div aria-live="polite" aria-busy={busy}>
        {busy && found === null && <p className="muted">Ищу…</p>}
        {found !== null && found.data.length === 0 && (
          <div className="history-empty">
            <p className="history-empty-title">Ничего не нашлось по запросу «{found.query}»</p>
          </div>
        )}
        {found !== null && found.data.length > 0 && (
          <ul className={busy ? "history-list search-stale" : "history-list"}>
            {found.data.map((hit) => (
              <li
                key={[hit.kind, hit.id, hit.start, hit.char_start, hit.message, hit.text].join("|")}
              >
                <HitCard hit={hit} now={now} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
