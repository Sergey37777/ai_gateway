import { useState, type FormEvent } from "react";
import { userMessage } from "../api/errors";
import type { Project, ProjectFields } from "../api/projects";
import { useIsCloud, useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { MAX_HINT } from "../transcribe/storedHint";

interface Props {
  project: Project;
  /** Имена чат-моделей шлюза. */
  models: readonly string[];
  onSave: (fields: ProjectFields) => Promise<void>;
  onCancel: () => void;
}

const MAX_NAME = 200;
const MAX_INSTRUCTIONS = 2000;

/** Название, словарь, указания и модель проекта. */
export function ProjectForm({ project, models, onSave, onCancel }: Props) {
  const isCloud = useIsCloud();
  const modelLabel = useModelLabel();
  const [name, setName] = useState(project.name);
  const [hint, setHint] = useState(project.hint);
  const [instructions, setInstructions] = useState(project.instructions);
  const [model, setModel] = useState(project.model ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // выбранную модель могли удалить: настройка не должна пропасть молча
  const lost = model !== "" && !models.includes(model);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    onSave({
      name: name.trim(),
      hint: hint.trim(),
      instructions: instructions.trim(),
      model: model === "" ? null : model,
    }).catch((e: unknown) => {
      setBusy(false);
      setError(userMessage(e));
    });
  };

  return (
    <form className="sheet stack" aria-label="Настройки проекта" onSubmit={submit}>
      {error !== null && <ErrorBanner message={error} />}
      <div className="field">
        <label htmlFor="project-name">Название</label>
        <input
          id="project-name"
          type="text"
          maxLength={MAX_NAME}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="field">
        <label htmlFor="project-hint">Имена и термины</label>
        <textarea
          id="project-hint"
          rows={2}
          maxLength={MAX_HINT}
          placeholder="Анна Ким, Kafka, Прометей"
          aria-describedby="project-hint-note"
          value={hint}
          onChange={(event) => {
            setHint(event.target.value);
          }}
        />
        <p id="project-hint-note" className="muted small">
          Через запятую. Подставляются в подсказку, когда вы распознаёте запись для этого проекта.
        </p>
      </div>
      <div className="field">
        <label htmlFor="project-instructions">Указания для модели</label>
        <textarea
          id="project-instructions"
          rows={4}
          maxLength={MAX_INSTRUCTIONS}
          placeholder="О чём проект, кто участвует, как отвечать"
          aria-describedby="project-instructions-note"
          value={instructions}
          onChange={(event) => {
            setInstructions(event.target.value);
          }}
        />
        <p id="project-instructions-note" className="muted small">
          Модель учитывает их в диалогах и вопросах проекта.
        </p>
      </div>
      <div className="field">
        <label htmlFor="project-model">Модель для вопросов</label>
        <select
          id="project-model"
          value={model}
          onChange={(event) => {
            setModel(event.target.value);
          }}
        >
          <option value="">Как обычно</option>
          {lost && <option value={model}>{`${model} — недоступна`}</option>}
          {models.map((id) => (
            <option key={id} value={id}>
              {modelLabel(id)}
            </option>
          ))}
        </select>
        {isCloud(model) && (
          <p className="muted small">
            Облачная модель: вопросы проекта и материалы к ним уходят в интернет.
          </p>
        )}
      </div>
      <div className="row">
        <button type="submit" disabled={busy || name.trim() === ""}>
          Сохранить
        </button>
        <button type="button" className="button-secondary" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}
