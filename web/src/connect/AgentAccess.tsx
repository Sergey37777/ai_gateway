import { useEffect, useState } from "react";
import * as agentsApi from "../api/agents";
import { userMessage } from "../api/errors";
import type { MaterialKind } from "../api/types";

interface Props {
  kind: MaterialKind;
  id: string;
  /** Подмена API в тестах. */
  deps?: Partial<typeof agentsApi>;
}

/** Переключатель «Доступно агентам» на самом материале; состояние неизвестно — не показывается. */
export function AgentAccess({ kind, id, deps }: Props) {
  const [api] = useState(() => ({ ...agentsApi, ...deps }));
  // состояние — вместе с id: пока грузится другой материал, прежняя отметка не показывается
  const [state, setState] = useState<{ id: string; allowed: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const stale = new AbortController();
    api.getMaterials().then(
      (materials) => {
        if (stale.signal.aborted) return;
        const found = materials.find((m) => m.kind === kind && m.id === id);
        setState(found === undefined ? null : { id, allowed: found.allowed });
        setError(null);
      },
      () => {
        // отметка — не главное на экране: о недоступном шлюзе скажет сам материал
      },
    );
    return () => {
      stale.abort();
    };
  }, [api, kind, id]);

  if (state?.id !== id) return null;
  const { allowed } = state;
  return (
    <span className="agent-access">
      <label title="Смогут ли ИИ-агенты, подключённые к архиву, прочитать это">
        <input
          type="checkbox"
          checked={allowed}
          onChange={() => {
            setState({ id, allowed: !allowed });
            setError(null);
            api.setAccess([{ kind, id }], !allowed).catch((e: unknown) => {
              setState({ id, allowed });
              setError(userMessage(e));
            });
          }}
        />
        Доступно агентам
      </label>
      {error !== null && (
        <span className="small install-bad" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
