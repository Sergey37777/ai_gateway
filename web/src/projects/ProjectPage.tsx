import { useEffect, useRef, useState } from "react";
import { ActionBoard } from "../actions/ActionBoard";
import { userMessage } from "../api/errors";
import type { Project, ProjectMaterial } from "../api/projects";
import type { MaterialKind, UiConfig } from "../api/types";
import { useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatDate } from "../history/format";
import { SearchScreen } from "../search/SearchScreen";
import { useProjects } from "./context";
import { kindLabel, materialHash, materialsLabel } from "./format";
import { ProjectForm } from "./ProjectForm";
import { ProjectPicker } from "./ProjectPicker";
import type { ProjectsDeps } from "./ProjectsScreen";
import { sameItem } from "./state";

interface Props {
  project: Project;
  config: UiConfig;
  api: ProjectsDeps;
}

const CREATE: { kind: MaterialKind; label: string; hash: string }[] = [
  { kind: "transcription", label: "Новая запись", hash: "transcribe" },
  { kind: "document", label: "Новый документ", hash: "documents" },
  { kind: "conversation", label: "Новый диалог", hash: "chat" },
];

/** Страница проекта: поиск и вопросы по нему, его материалы и настройки. */
export function ProjectPage({ project, config, api }: Props) {
  const { put, forget, move, setTarget, failure } = useProjects();
  const modelLabel = useModelLabel();
  const models = config.models.filter((m) => m.kind === "chat");
  const [materials, setMaterials] = useState<ProjectMaterial[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [now] = useState(() => new Date());
  const requestRef = useRef(0);

  // в проекте появилось то, чего ещё нет в списке, — названия перечитываются
  const { items } = project;
  const unknown =
    materials === null
      ? "all"
      : items
          .filter((item) => !materials.some((m) => sameItem(m, item)))
          .map((item) => item.id)
          .join();
  useEffect(() => {
    if (unknown === "") return;
    const request = ++requestRef.current;
    api.getProjectMaterials().then(
      (found) => {
        if (request !== requestRef.current) return;
        setError(null);
        setMaterials(found);
      },
      (e: unknown) => {
        if (request === requestRef.current) setError(userMessage(e));
      },
    );
  }, [api, unknown]);

  const own = materials?.filter((m) => items.some((item) => sameItem(item, m))) ?? null;
  const failed =
    failure !== null && failure.items.some((ref) => items.some((item) => sameItem(item, ref)));

  const remove = () => {
    const question =
      `Удалить проект «${project.name}»? Его материалы останутся в архиве, задачи из записей — ` +
      "у записей. Пропадут задачи, добавленные здесь вручную, и задачи уже удалённых записей.";
    if (!window.confirm(question)) return;
    api.deleteProject(project.id).then(
      () => {
        window.location.hash = "projects";
        forget(project.id);
      },
      (e: unknown) => {
        setError(userMessage(e));
      },
    );
  };

  return (
    <div className="stack project">
      <a className="record-back" href="#projects">
        Все проекты
      </a>
      {editing ? (
        <ProjectForm
          project={project}
          models={models.map((m) => m.id)}
          onSave={async (fields) => {
            put(await api.updateProject(project.id, fields));
            setEditing(false);
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      ) : (
        <header className="project-head">
          <h2 className="chat-title">{project.name}</h2>
          <div className="record-actions">
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                setEditing(true);
              }}
            >
              Настроить
            </button>
            <button type="button" className="button-secondary button-quiet-danger" onClick={remove}>
              Удалить проект
            </button>
          </div>
          <dl className="project-about">
            {project.hint !== "" && (
              <>
                <dt>Имена и термины</dt>
                <dd>{project.hint}</dd>
              </>
            )}
            {project.instructions !== "" && (
              <>
                <dt>Указания</dt>
                <dd>{project.instructions}</dd>
              </>
            )}
            {project.model !== null && (
              <>
                <dt>Модель</dt>
                <dd>{modelLabel(project.model)}</dd>
              </>
            )}
          </dl>
        </header>
      )}
      {error !== null && <ErrorBanner message={error} />}

      <ActionBoard
        scope={{ kind: "project", id: project.id }}
        models={models}
        preferred={project.model}
        hint={project.hint}
        contents={items.map((item) => item.id).join()}
      />

      <div className="project-body">
        <section aria-label="Поиск по проекту">
          <SearchScreen
            visible
            project={project}
            models={models}
            {...(api.search !== undefined && { deps: api.search })}
          />
        </section>

        <section className="stack" aria-label="Материалы">
          <div className="project-actions">
            <h3>Материалы</h3>
            {CREATE.map(({ kind, label, hash }) => (
              <button
                key={kind}
                type="button"
                className="button-secondary"
                onClick={() => {
                  setTarget(kind, project.id);
                  window.location.hash = hash;
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className="button-secondary"
              aria-expanded={picking}
              onClick={() => {
                setPicking((value) => !value);
              }}
            >
              Добавить из архива
            </button>
          </div>
          {picking && materials !== null && (
            <ProjectPicker
              project={project}
              materials={materials}
              onDone={() => {
                setPicking(false);
              }}
            />
          )}
          {failed && (
            <p className="small install-bad" role="alert">
              {failure.message}
            </p>
          )}
          {own === null && error === null && <p className="muted">Загрузка…</p>}
          {own !== null && own.length === 0 && (
            <p className="muted">
              В проекте пока пусто. Добавьте то, что уже есть в архиве, или создайте новое — оно
              сразу попадёт сюда.
            </p>
          )}
          {own !== null && own.length > 0 && (
            <>
              <p className="muted small">{materialsLabel(own.length)}</p>
              <ul className="history-list" aria-label="Материалы проекта">
                {own.map((material) => (
                  <li key={`${material.kind}:${material.id}`} className="project-item">
                    <a href={materialHash(material)}>
                      <span className="history-title">{material.title}</span>
                      <span className="history-meta">
                        {kindLabel(material)} · {formatDate(material.created_at, now)}
                      </span>
                    </a>
                    <button
                      type="button"
                      className="button-secondary"
                      aria-label={`Убрать «${material.title}» из проекта`}
                      title="Убрать из проекта: сам материал останется в архиве"
                      onClick={() => {
                        void move([{ kind: material.kind, id: material.id }], null);
                      }}
                    >
                      Убрать
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
