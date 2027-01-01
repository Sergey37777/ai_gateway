import { useId } from "react";
import { MAX_TITLE, problems, SECTIONS, type Draft } from "./sections";

interface Props {
  draft: Draft;
  onChange: (draft: Draft) => void;
}

/** Поля страницы; что мешает сохранить — под ними. */
export function PageForm({ draft, onChange }: Props) {
  const id = useId();
  const wrong = problems(draft);
  return (
    <div className="stack knowledge-form">
      <div className="field">
        <label htmlFor={`${id}-title`}>Название</label>
        <input
          id={`${id}-title`}
          type="text"
          // вставленный длинный текст не обрезается молча: о пределе скажет проверка
          maxLength={MAX_TITLE * 2}
          value={draft.title}
          onChange={(event) => {
            onChange({ ...draft, title: event.target.value });
          }}
        />
      </div>
      {SECTIONS.map(({ id: section, label, hint, required }) => (
        <div className="field" key={section}>
          <label htmlFor={`${id}-${section}`}>
            {label}
            {!required && <span className="muted"> — необязательно</span>}
          </label>
          <textarea
            id={`${id}-${section}`}
            rows={section === "solution" ? 10 : 3}
            placeholder={hint}
            value={draft.sections[section]}
            onChange={(event) => {
              onChange({
                ...draft,
                sections: { ...draft.sections, [section]: event.target.value },
              });
            }}
          />
        </div>
      ))}
      {wrong.length > 0 && (
        <ul className="knowledge-problems">
          {wrong.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
