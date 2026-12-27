import { useEffect, useRef, useState } from "react";
import { userMessage } from "../api/errors";
import type { getModelDetails } from "../api/models";
import type { DetailsState } from "./CatalogCard";

// браузер держит ~6 соединений с одним адресом: часть оставить опросу и кнопкам
const PARALLEL = 4;

/** Устройство моделей из списка: читается по нескольку сразу, прочитанное не запрашивается. */
export function useDetails(
  sources: readonly string[],
  load: typeof getModelDetails,
): ReadonlyMap<string, DetailsState> {
  const [known, setKnown] = useState<ReadonlyMap<string, DetailsState>>(() => new Map());
  const requested = useRef(new Set<string>());
  const active = useRef(0);
  const wanted = useRef<readonly string[]>([]);
  const loadRef = useRef(load);
  const key = sources.join("\n");

  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    // очередь заменяется целиком: модели прежнего поиска больше не нужны
    wanted.current = key === "" ? [] : key.split("\n");
    const next = () => {
      const source = wanted.current.find((s) => !requested.current.has(s));
      if (source === undefined || active.current >= PARALLEL) return;
      requested.current.add(source);
      active.current += 1;
      void loadRef
        .current(source)
        .catch((error: unknown) => ({ error: userMessage(error) }))
        .then((state) => {
          setKnown((map) => new Map(map).set(source, state));
        })
        .finally(() => {
          active.current -= 1;
          next();
        });
      next();
    };
    next();
  }, [key]);

  return known;
}
