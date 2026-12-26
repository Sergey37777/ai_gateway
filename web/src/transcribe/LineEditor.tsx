import { formatClock } from "./exports";
import type { LineEditorState, LineEdit } from "./useLineEditor";

interface Props {
  edit: LineEdit;
  editor: LineEditorState;
  /** Имя спикера над полем (в «Репликах»). */
  name?: string;
  className?: string;
  /** Перечитать запись после 409: черновик при этом закрывается. */
  onReload?: () => void;
}

/** Строка расшифровки в режиме правки: Enter — сохранить, Esc — отмена. */
export function LineEditor({ edit, editor, name, className = "", onReload }: Props) {
  const empty = edit.draft.trim() === "";
  return (
    <li className={`segment segment-editing ${className}`.trim()}>
      <span className="segment-time">
        <span className="timestamp">{formatClock(edit.start)}</span>
      </span>
      <div className="line-editor">
        {name !== undefined && <span className="utterance-speaker">{name}</span>}
        <textarea
          aria-label={`Текст строки ${formatClock(edit.start)}`}
          autoFocus
          rows={Math.min(12, Math.max(2, Math.ceil(edit.draft.length / 60)))}
          value={edit.draft}
          readOnly={edit.saving}
          onChange={(event) => {
            editor.change(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              // перевод строки в расшифровке не хранится
              event.preventDefault();
              editor.save();
            }
            if (event.key === "Escape") editor.close();
          }}
        />
        {edit.error !== null && (
          <p className="line-error" role="alert">
            {edit.error}
          </p>
        )}
        <div className="line-actions">
          {edit.conflict && onReload !== undefined ? (
            <button
              type="button"
              onClick={() => {
                editor.close();
                onReload();
              }}
            >
              Загрузить заново
            </button>
          ) : (
            <button type="button" disabled={edit.saving} onClick={editor.save}>
              {edit.saving ? "Сохранение…" : empty ? "Удалить строку" : "Сохранить"}
            </button>
          )}
          <button
            type="button"
            className="button-secondary"
            disabled={edit.saving}
            onClick={editor.close}
          >
            Отмена
          </button>
          <span className="muted small">
            {edit.conflict
              ? "Скопируйте свой текст: при загрузке он пропадёт"
              : "Enter — сохранить, Esc — отмена"}
          </span>
        </div>
      </div>
    </li>
  );
}
