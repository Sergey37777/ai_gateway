import { useState } from "react";
import type { ItemRef, Project, ProjectMaterial } from "../api/projects";
import type { MaterialKind } from "../api/types";
import { formatDate } from "../history/format";
import { projectOf, useProjects } from "./context";
import { kindLabel } from "./format";

interface Props {
  project: Project;
  materials: readonly ProjectMaterial[];
  onDone: () => void;
}

type Filter = MaterialKind | "free" | "all";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "free", label: "Без проекта" },
  { id: "all", label: "Всё" },
  { id: "transcription", label: "Записи" },
  { id: "document", label: "Документы" },
  { id: "conversation", label: "Диалоги" },
];

const isFilter = (value: string): value is Filter => FILTERS.some(({ id }) => id === value);
const keyOf = ({ kind, id }: ItemRef) => `${kind}:${id}`;

/** Добавить в проект то, что уже есть в архиве: сразу несколько отметок. */
export function ProjectPicker({ project, materials, onDone }: Props) {
  const { projects, move, failure } = useProjects();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("free");
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now] = useState(() => new Date());

  const wanted = query.trim().toLowerCase();
  const others = materials
    .map((material) => ({ material, owner: projectOf(projects, material.kind, material.id) }))
    .filter(({ owner }) => owner?.id !== project.id);
  const shown = others.filter(
    ({ material, owner }) =>
      (filter === "all" || (filter === "free" ? owner === null : material.kind === filter)) &&
      material.title.toLowerCase().includes(wanted),
  );
  const chosen = others.map(({ material }) => material).filter((m) => picked.has(keyOf(m)));
  const unpicked = shown.filter(({ material }) => !picked.has(keyOf(material)));

  const add = async () => {
    setBusy(true);
    setFailed(false);
    const done = await move(
      chosen.map(({ kind, id }) => ({ kind, id })),
      project.id,
    );
    setBusy(false);
    if (done) onDone();
    else setFailed(true);
  };

  return (
    <section className="sheet" aria-label="Добавить из архива">
      <div className="connect-pick">
        <div className="field">
          <label htmlFor="project-pick-query">Название</label>
          <input
            id="project-pick-query"
            type="search"
            value={query}
            placeholder="Часть названия"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
        </div>
        <div className="field">
          <label htmlFor="project-pick-filter">Показать</label>
          <select
            id="project-pick-filter"
            value={filter}
            onChange={(event) => {
              if (isFilter(event.target.value)) setFilter(event.target.value);
            }}
          >
            {FILTERS.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="muted">Ничего не найдено.</p>
      ) : (
        <ul className="materials" aria-label="Материалы архива">
          {shown.map(({ material, owner }) => {
            const key = keyOf(material);
            return (
              <li key={key}>
                <label className="material">
                  <input
                    type="checkbox"
                    checked={picked.has(key)}
                    onChange={() => {
                      setPicked((current) => {
                        const next = new Set(current);
                        if (!next.delete(key)) next.add(key);
                        return next;
                      });
                    }}
                  />
                  <span className="material-title">{material.title}</span>
                  <span className="small muted">
                    {kindLabel(material)} · {formatDate(material.created_at, now)}
                    {owner !== null && ` · сейчас в «${owner.name}»`}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {failed && failure !== null && (
        <p className="small install-bad" role="alert">
          {failure.message}
        </p>
      )}
      <div className="connect-pick">
        <button
          type="button"
          disabled={busy || chosen.length === 0}
          onClick={() => {
            void add();
          }}
        >
          {`Добавить выбранные (${String(chosen.length)})`}
        </button>
        <button
          type="button"
          className="button-secondary"
          disabled={unpicked.length === 0}
          onClick={() => {
            const keys = unpicked.map(({ material }) => keyOf(material));
            setPicked((current) => new Set([...current, ...keys]));
          }}
        >
          {`Отметить показанные (${String(unpicked.length)})`}
        </button>
        <button type="button" className="button-secondary" onClick={onDone}>
          Закрыть
        </button>
      </div>
    </section>
  );
}
