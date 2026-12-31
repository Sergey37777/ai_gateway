/** Список проектов после переноса материалов. */

import type { ItemRef, Project } from "../api/projects";

export function sameItem(a: ItemRef, b: ItemRef): boolean {
  return a.id === b.id && a.kind === b.kind;
}

/** Материал — не больше чем в одном проекте: из прежнего он уходит. */
export function moved(
  projects: readonly Project[],
  items: readonly ItemRef[],
  target: string | null,
): Project[] {
  const refs = items.map(({ kind, id }) => ({ kind, id }));
  return projects.map((project) => {
    const rest = project.items.filter((item) => !refs.some((ref) => sameItem(ref, item)));
    return { ...project, items: project.id === target ? [...rest, ...refs] : rest };
  });
}
