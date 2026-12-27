import type { SearchStatus } from "../api/types";

/** Сколько проиндексировано, что не удалось и чего не хватает для поиска по смыслу. */
export function IndexState({ status }: { status: SearchStatus }) {
  const { enabled, available, model, total, indexed, failed } = status;
  return (
    <div className="search-state muted small">
      <p className="tabular">
        {indexed < total
          ? `Проиндексировано ${String(indexed)} из ${String(total)}`
          : `Проиндексировано: ${String(total)}`}
      </p>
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
