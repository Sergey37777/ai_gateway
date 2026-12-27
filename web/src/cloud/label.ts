/** Подпись облачных моделей в списках: чтобы было видно, что запрос уйдёт в интернет. */

import { createContext, useContext } from "react";

export const CloudNames = createContext<ReadonlySet<string>>(new Set());

export function useIsCloud(): (name: string) => boolean {
  const names = useContext(CloudNames);
  return (name) => names.has(name);
}

export function modelLabel(name: string, cloud: boolean): string {
  return cloud ? `${name} · облако` : name;
}
