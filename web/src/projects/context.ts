/** Проекты для всех экранов: в каком проекте материал и куда попадёт новый (этап 16). */

import { createContext, useContext } from "react";
import type { ItemRef, Project } from "../api/projects";
import type { MaterialKind } from "../api/types";
import { sameItem } from "./state";

/** Проект для новых материалов каждого вида: выбирается на экране или на странице проекта. */
export type Targets = Readonly<Record<MaterialKind, string | null>>;

export interface ProjectsValue {
  projects: readonly Project[];
  status: "loading" | "ready" | "error";
  /** Почему список не загрузился. */
  error: string | null;
  reload: () => void;
  /** Проект создан или изменён. */
  put: (project: Project) => void;
  forget: (id: string) => void;
  /** Переносит в проект (`null` — убирает); `false` — не вышло, причина в `failure`. */
  move: (items: readonly ItemRef[], project: string | null) => Promise<boolean>;
  failure: { items: readonly ItemRef[]; message: string } | null;
  targets: Targets;
  setTarget: (kind: MaterialKind, project: string | null) => void;
}

export const NO_TARGETS: Targets = { transcription: null, document: null, conversation: null };

export const ProjectsContext = createContext<ProjectsValue>({
  projects: [],
  status: "ready",
  error: null,
  reload: () => undefined,
  put: () => undefined,
  forget: () => undefined,
  move: () => Promise.resolve(false),
  failure: null,
  targets: NO_TARGETS,
  setTarget: () => undefined,
});

export function useProjects(): ProjectsValue {
  return useContext(ProjectsContext);
}

export function projectOf(
  projects: readonly Project[],
  kind: MaterialKind,
  id: string | null,
): Project | null {
  if (id === null) return null;
  return projects.find((p) => p.items.some((item) => sameItem(item, { kind, id }))) ?? null;
}

export function projectById(projects: readonly Project[], id: string | null): Project | null {
  return projects.find((project) => project.id === id) ?? null;
}
