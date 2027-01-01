import { useState, type ComponentProps, type FormEvent } from "react";
import { userMessage } from "../api/errors";
import * as projectsApi from "../api/projects";
import type { UiConfig } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { projectHash } from "../route";
import type { SearchScreen } from "../search/SearchScreen";
import { projectById, useProjects } from "./context";
import { materialsLabel } from "./format";
import { ProjectPage } from "./ProjectPage";

export type ProjectsDeps = typeof projectsApi & {
  search?: NonNullable<ComponentProps<typeof SearchScreen>["deps"]>;
};

interface Props {
  config: UiConfig;
  /** `#projects/<id>` — страница проекта; `null` — список. */
  projectId: string | null;
  /** Подмена API в тестах. */
  deps?: Partial<ProjectsDeps>;
}

/** Проекты: записи, документы и диалоги одной темы вместе (этап 16). */
export function ProjectsScreen({ config, projectId, deps }: Props) {
  const [api] = useState<ProjectsDeps>(() => ({ ...projectsApi, ...deps }));
  const { projects, status, error: failed, reload } = useProjects();

  if (status === "loading") return <p className="muted">Загрузка…</p>;
  if (status === "error") {
    return <ErrorBanner message={failed ?? "Проекты не загрузились"} onRetry={reload} />;
  }
  if (projectId === null) return <ProjectList api={api} />;
  const project = projectById(projects, projectId);
  if (project === null) {
    return (
      <div className="record-missing">
        <p>Проект не найден — возможно, его удалили</p>
        <a href="#projects">Все проекты</a>
      </div>
    );
  }
  return <ProjectPage key={project.id} project={project} config={config} api={api} />;
}

function ProjectList({ api }: { api: ProjectsDeps }) {
  const { projects, put } = useProjects();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    api.createProject({ name: name.trim() }).then(
      (project) => {
        put(project);
        window.location.hash = projectHash(project.id);
      },
      (e: unknown) => {
        setBusy(false);
        setError(userMessage(e));
      },
    );
  };

  return (
    <div className="history">
      <form className="search-form search-form-short" onSubmit={create}>
        <div className="history-search">
          <input
            type="text"
            aria-label="Название нового проекта"
            placeholder="Название нового проекта"
            maxLength={200}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </div>
        <button type="submit" disabled={busy || name.trim() === ""}>
          Создать
        </button>
      </form>
      {error !== null && <ErrorBanner message={error} />}
      {projects.length === 0 ? (
        <div className="history-empty">
          <p className="history-empty-title">Проектов пока нет</p>
          <p className="muted">
            Проект собирает записи, документы и диалоги по одной теме: по ним можно искать и
            спрашивать модель отдельно от остального архива, а имена, термины и указания для модели
            задаются один раз.
          </p>
        </div>
      ) : (
        <ul className="history-list" aria-label="Проекты">
          {projects.map((project) => (
            <li key={project.id}>
              <a className="history-item" href={projectHash(project.id)}>
                <span className="history-title">{project.name}</span>
                <span className="history-status">{materialsLabel(project.items.length)}</span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
