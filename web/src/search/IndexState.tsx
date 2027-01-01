import type { SearchStatus } from "../api/types";

/** Чего не хватает поиску: не всё проиндексировано, что-то не вышло, нет модели. В порядке — ничего. */
export function IndexState({ status }: { status: SearchStatus }) {
  const { enabled, available, model, total, indexed, failed } = status;
  if (enabled && available && indexed >= total && failed.length === 0) return null;
  return (
    <div className="search-state muted small">
      {indexed < total && (
        <p className="tabular">{`Проиндексировано ${String(indexed)} из ${String(total)}`}</p>
      )}
      {!enabled && <p>Ищу только по словам: модель поиска не настроена</p>}
      {enabled && !available && model !== null && (
        <p>
          Ищу только по словам: модель поиска не отвечает. Если она не установлена, выполните{" "}
          <code>ollama pull {model}</code>
        </p>
      )}
      {failed.length > 0 && (
        <details>
          <summary>Не удалось проиндексировать: {failed.length}</summary>
          <ul>
            {failed.map((item) => (
              <li key={`${item.kind}-${item.id}`}>
                {item.title}: {item.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
