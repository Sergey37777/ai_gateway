import { useState, type ReactNode } from "react";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { TitleEditor } from "../components/TitleEditor";

interface Props {
  /** `null` — диалога ещё нет: переименовывать и удалять нечего. */
  title: string | null;
  saving: boolean;
  /** Выбор модели: на узком экране — под названием. */
  model: ReactNode;
  /** Проект и доступ агентам сохранённого диалога. */
  access: ReactNode;
  listOpen: boolean;
  onOpenList: () => void;
  onRename: (title: string) => void;
  onSettings: () => void;
  onDelete: () => void;
}

/** Строка над перепиской: список (на телефоне), название, модель и «⋯». */
export function ChatBar({
  title,
  saving,
  model,
  access,
  listOpen,
  onOpenList,
  onRename,
  onSettings,
  onDelete,
}: Props) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="chat-bar chat-column">
      <button
        type="button"
        className="button-icon chat-sidebar-toggle"
        aria-label="Диалоги"
        aria-expanded={listOpen}
        onClick={onOpenList}
      >
        <Icon name="list" />
      </button>
      <div className="chat-bar-main">
        {renaming && title !== null ? (
          <TitleEditor
            title={title}
            onSave={(value) => {
              setRenaming(false);
              onRename(value);
            }}
            onCancel={() => {
              setRenaming(false);
            }}
          />
        ) : (
          <h2 className="chat-title">{title ?? "Новый чат"}</h2>
        )}
        {saving && <span className="muted small chat-saving">Сохранение…</span>}
        {model}
      </div>
      <Menu label="Действия с диалогом">
        {(close) => (
          <>
            {title !== null && (
              <>
                {access}
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    close();
                    setRenaming(true);
                  }}
                >
                  Переименовать
                </button>
              </>
            )}
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                close();
                onSettings();
              }}
            >
              Настройки ответа
            </button>
            {title !== null && (
              <button
                type="button"
                className="menu-item menu-item-danger"
                onClick={() => {
                  close();
                  onDelete();
                }}
              >
                Удалить диалог
              </button>
            )}
          </>
        )}
      </Menu>
    </div>
  );
}
