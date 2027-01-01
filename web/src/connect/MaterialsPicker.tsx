import { useEffect, useState } from "react";
import * as agentsApi from "../api/agents";
import type { Material } from "../api/agents";
import { userMessage } from "../api/errors";
import type { MaterialKind } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatDate } from "../history/format";
import { KIND_LABELS } from "../search/labels";

interface Props {
  /** Подмена API в тестах. */
  deps?: Partial<typeof agentsApi>;
}

type Filter = MaterialKind | "all" | "open";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "Всё" },
  { id: "open", label: "Только открытые" },
  { id: "transcription", label: "Записи" },
  { id: "document", label: "Документы" },
  { id: "conversation", label: "Диалоги" },
];

const isFilter = (value: string): value is Filter => FILTERS.some(({ id }) => id === value);

/** Что видят агенты: отметки на записях, документах и диалогах. */
export function MaterialsPicker({ deps }: Props) {
  const [api] = useState(() => ({ ...agentsApi, ...deps }));
  const [materials, setMaterials] = useState<Material[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [now] = useState(() => new Date());

  useEffect(() => {
    api.getMaterials().then(setMaterials, (e: unknown) => {
      setError(userMessage(e));
    });
  }, [api]);

  if (materials === null) {
    return error === null ? <p className="muted">Загрузка…</p> : <ErrorBanner message={error} />;
  }

  const wanted = query.trim().toLowerCase();
  const shown = materials.filter(
    (m) =>
      (filter === "all" || (filter === "open" ? m.allowed : m.kind === filter)) &&
      m.title.toLowerCase().includes(wanted),
  );
  const closed = shown.filter((m) => !m.allowed);
  const open = shown.filter((m) => m.allowed);
  const total = materials.filter((m) => m.allowed).length;

  const change = async (items: Material[], allowed: boolean) => {
    setBusy(true);
    setError(null);
    // отметка видна сразу; не сохранилась — показываем, что на сервере
    const changed = new Set(items.map((m) => m.id));
    setMaterials((prev) => prev?.map((m) => (changed.has(m.id) ? { ...m, allowed } : m)) ?? null);
    try {
      await api.setAccess(items, allowed);
    } catch (e) {
      setError(userMessage(e));
      await api.getMaterials().then(setMaterials, () => {
        setMaterials(materials);
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p aria-live="polite">{`Агентам открыто: ${String(total)} из ${String(materials.length)}.`}</p>
      {error !== null && <ErrorBanner message={error} />}
      <div className="connect-pick">
        <div className="field">
          <label htmlFor="materials-query">Название</label>
          <input
            id="materials-query"
            type="search"
            value={query}
            placeholder="Часть названия"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="materials-filter">Показать</label>
          <select
            id="materials-filter"
            value={filter}
            onChange={(event) => {
              if (isFilter(event.target.value)) setFilter(event.target.value);
            }}
          >
            {FILTERS.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="muted">Ничего не найдено.</p>
      ) : (
        <ul className="materials" aria-label="Материалы архива">
          {shown.map((m) => (
            <li key={`${m.kind}:${m.id}`}>
              <label className="material">
                <input
                  type="checkbox"
                  checked={m.allowed}
                  onChange={() => {
                    void change([m], !m.allowed);
                  }}
                />
                <span className="material-title">{m.title}</span>
                <span className="small muted">
                  {`${KIND_LABELS[m.kind]} · ${formatDate(m.created_at, now)}`}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="connect-pick">
        <button
          type="button"
          className="button-secondary"
          disabled={busy || closed.length === 0}
          onClick={() => {
            const question = `Открыть агентам показанные материалы: ${String(closed.length)}?`;
            if (window.confirm(question)) void change(closed, true);
          }}
        >
          {`Открыть показанные (${String(closed.length)})`}
        </button>
        <button
          type="button"
          className="button-secondary"
          disabled={busy || open.length === 0}
          onClick={() => {
            void change(open, false);
          }}
        >
          {`Закрыть показанные (${String(open.length)})`}
        </button>
      </div>
    </>
  );
}
