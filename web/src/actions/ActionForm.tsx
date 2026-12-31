import { useId, useState, type FormEvent } from "react";
import type { ActionFields, ActionKind } from "../api/actions";

interface Props {
  initial: ActionFields;
  /** Известные имена — подсказки в поле ответственного. */
  owners: readonly string[];
  submit: string;
  onSave: (fields: ActionFields) => void;
  onCancel: () => void;
}

/** Правка пункта или новый: у решения нет ни ответственного, ни срока. */
export function ActionForm({ initial, owners, submit, onSave, onCancel }: Props) {
  const [fields, setFields] = useState(initial);
  const id = useId();
  const task = fields.kind === "task";
  const set = (change: Partial<ActionFields>) => {
    setFields((current) => ({ ...current, ...change }));
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const text = fields.text.trim();
    if (text === "") return;
    onSave(
      task
        ? { ...fields, text, owner: fields.owner.trim(), due: fields.due.trim() }
        : { kind: "decision", text, owner: "", due: "", due_date: null },
    );
  };

  return (
    <form className="action-form" onSubmit={save}>
      <label className="action-form-text">
        {task ? "Что сделать" : "Что решили"}
        <input
          type="text"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- форму открыли, чтобы писать
          autoFocus
          maxLength={500}
          value={fields.text}
          onChange={(event) => {
            set({ text: event.target.value });
          }}
        />
      </label>
      <label>
        Вид
        <select
          value={fields.kind}
          onChange={(event) => {
            const kind: ActionKind = event.target.value === "decision" ? "decision" : "task";
            set({ kind });
          }}
        >
          <option value="task">Задача</option>
          <option value="decision">Решение</option>
        </select>
      </label>
      {task && (
        <>
          <label>
            Ответственный
            <input
              type="text"
              list={id}
              maxLength={100}
              value={fields.owner}
              onChange={(event) => {
                set({ owner: event.target.value });
              }}
            />
          </label>
          <datalist id={id}>
            {owners
              .filter((owner) => owner !== "")
              .map((owner) => (
                <option key={owner} value={owner} />
              ))}
          </datalist>
          <label>
            Срок словами
            <input
              type="text"
              maxLength={100}
              placeholder="до пятницы"
              value={fields.due}
              onChange={(event) => {
                set({ due: event.target.value });
              }}
            />
          </label>
          <label>
            Точная дата
            <input
              type="date"
              value={fields.due_date ?? ""}
              onChange={(event) => {
                set({ due_date: event.target.value === "" ? null : event.target.value });
              }}
            />
          </label>
        </>
      )}
      <div className="action-form-buttons">
        <button type="submit" disabled={fields.text.trim() === ""}>
          {submit}
        </button>
        <button type="button" className="button-secondary" onClick={onCancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}
