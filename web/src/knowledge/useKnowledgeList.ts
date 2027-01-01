import { useCallback, useEffect, useRef, useState } from "react";
import { userMessage } from "../api/errors";
import { listKnowledge, type KnowledgeList } from "../api/knowledge";

interface Loaded {
  list: KnowledgeList | null;
  error: string | null;
}

/** Страницы и предложения для вкладки и её счётчика: перечитывает при смене экрана и возврате. */
export function useKnowledgeList(
  ready: boolean,
  load: typeof listKnowledge = listKnowledge,
): Loaded & { refresh: () => void } {
  const [state, setState] = useState<Loaded>({ list: null, error: null });
  // ответ на устаревший запрос не затирает свежий
  const latest = useRef(0);

  const refresh = useCallback(() => {
    const started = ++latest.current;
    load().then(
      (list) => {
        if (started !== latest.current) return;
        setState((current) =>
          current.error === null && JSON.stringify(current.list) === JSON.stringify(list)
            ? current
            : { list, error: null },
        );
      },
      (error: unknown) => {
        if (started !== latest.current) return;
        // прежний список остаётся: сбой посреди работы его не отменяет
        setState((current) =>
          current.list === null ? { list: null, error: userMessage(error) } : current,
        );
      },
    );
  }, [load]);

  useEffect(() => {
    if (!ready) return undefined;
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("hashchange", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("hashchange", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, refresh]);

  return { ...state, refresh };
}
