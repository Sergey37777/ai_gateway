import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { userMessage } from "../api/errors";
import * as projectsApi from "../api/projects";
import type { ItemRef, Project } from "../api/projects";
import type { MaterialKind } from "../api/types";
import { NO_TARGETS, projectById, ProjectsContext, type ProjectsValue } from "./context";
import { moved } from "./state";

interface Props {
  children: ReactNode;
  /** Подмена API в тестах. */
  deps?: Partial<typeof projectsApi>;
}

interface Loaded {
  projects: Project[];
  status: ProjectsValue["status"];
  error: string | null;
}

/** Держит список проектов: перечитывает при смене экрана и возвращении в окно. */
export function ProjectsProvider({ children, deps }: Props) {
  const [api] = useState(() => ({ ...projectsApi, ...deps }));
  const [state, setState] = useState<Loaded>({ projects: [], status: "loading", error: null });
  const [failure, setFailure] = useState<ProjectsValue["failure"]>(null);
  const [targets, setTargets] = useState(NO_TARGETS);
  // список, запрошенный до местного изменения, его не знает и не должен затереть
  const version = useRef(0);

  const reload = useCallback(() => {
    const started = ++version.current;
    api.getProjects().then(
      (projects) => {
        if (started !== version.current) return;
        setState((current) =>
          current.status === "ready" &&
          JSON.stringify(current.projects) === JSON.stringify(projects)
            ? current
            : { projects, status: "ready", error: null },
        );
      },
      (error: unknown) => {
        if (started !== version.current) return;
        // прежний список остаётся: сбой посреди работы его не отменяет
        setState((current) =>
          current.status === "ready"
            ? current
            : { projects: [], status: "error", error: userMessage(error) },
        );
      },
    );
  }, [api]);

  useEffect(() => {
    reload();
    const onVisible = () => {
      if (document.visibilityState === "visible") reload();
    };
    window.addEventListener("hashchange", reload);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("hashchange", reload);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reload]);

  const change = useCallback((update: (projects: Project[]) => Project[]) => {
    version.current += 1;
    setState((current) => ({ projects: update(current.projects), status: "ready", error: null }));
  }, []);

  const move = useCallback(
    async (items: readonly ItemRef[], project: string | null) => {
      version.current += 1;
      setFailure(null);
      try {
        await api.moveItems(items, project);
      } catch (error) {
        setFailure({ items, message: userMessage(error) });
        return false;
      }
      change((projects) => moved(projects, items, project));
      return true;
    },
    [api, change],
  );

  const value = useMemo<ProjectsValue>(() => {
    const known = (id: string | null) => projectById(state.projects, id)?.id ?? null;
    return {
      ...state,
      reload,
      put: (project) => {
        change((projects) => {
          const rest = projects.filter((p) => p.id !== project.id);
          return [...rest, project].toSorted((a, b) => a.name.localeCompare(b.name, "ru"));
        });
      },
      forget: (id) => {
        change((projects) => projects.filter((p) => p.id !== id));
      },
      move,
      failure,
      // удалённый проект новые материалы не принимает
      targets: {
        transcription: known(targets.transcription),
        document: known(targets.document),
        conversation: known(targets.conversation),
      },
      setTarget: (kind: MaterialKind, project) => {
        setTargets((current) => ({ ...current, [kind]: project }));
      },
    };
  }, [state, reload, change, move, failure, targets]);

  return <ProjectsContext.Provider value={value}>{children}</ProjectsContext.Provider>;
}
