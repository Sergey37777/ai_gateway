/** Подпись моделей, запрос к которым уходит в интернет: «облако» или название стороннего шлюза. */

import { createContext, useContext } from "react";

export const CloudNames = createContext<ReadonlySet<string>>(new Set());
/** Модель → название стороннего шлюза (этап 14). */
export const GatewayNames = createContext<ReadonlyMap<string, string>>(new Map());

export function useIsCloud(): (name: string) => boolean {
  const names = useContext(CloudNames);
  return (name) => names.has(name);
}

/** Название стороннего шлюза модели; `undefined` — она не оттуда. */
export function useGatewayName(name: string): string | undefined {
  return useContext(GatewayNames).get(name);
}

/** `cloud` передают там, где признак уже известен из модели. */
export function useModelLabel(): (name: string, cloud?: boolean) => string {
  const clouds = useContext(CloudNames);
  const gateways = useContext(GatewayNames);
  return (name, cloud = clouds.has(name)) => {
    const source = gateways.get(name) ?? (cloud ? "облако" : null);
    return source === null ? name : `${name} · ${source}`;
  };
}
