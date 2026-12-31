import { useProjects } from "./context";

interface Props {
  value: string | null;
  onChange: (project: string | null) => void;
  /** Что значит «не выбран». */
  none?: string;
  label?: string;
  /** Подпись видна над списком. */
  id?: string;
  disabled?: boolean;
}

/** Выбор проекта; проектов нет — не показывается. */
export function ProjectSelect({
  value,
  onChange,
  none = "Без проекта",
  label = "Проект",
  id,
  disabled = false,
}: Props) {
  const { projects } = useProjects();
  if (projects.length === 0) return null;
  const select = (
    <select
      {...(id === undefined ? { "aria-label": label } : { id })}
      className="project-select"
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => {
        onChange(event.target.value === "" ? null : event.target.value);
      }}
    >
      <option value="">{none}</option>
      {projects.map((project) => (
        <option key={project.id} value={project.id}>
          {project.name}
        </option>
      ))}
    </select>
  );
  if (id === undefined) return select;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {select}
    </div>
  );
}
