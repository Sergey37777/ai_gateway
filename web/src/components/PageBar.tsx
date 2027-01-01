import { useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { Menu } from "./Menu";
import { TitleEditor } from "./TitleEditor";

interface Props {
  /** Куда возвращает стрелка. */
  back?: { href: string; label: string };
  title: string;
  /** Переименование — первым пунктом меню. */
  onRename?: (title: string) => void;
  /** Строка под названием: дата, длительность, состояние. */
  meta?: ReactNode;
  /** Перед названием (открыть список). */
  before?: ReactNode;
  /** Частые действия — справа, на виду. */
  children?: ReactNode;
  /** Редкие действия — в «⋯». */
  menu?: {
    label: string;
    renderItems?: (close: () => void) => ReactNode;
    /** Удаление — последним и красным. */
    remove?: { label: string; onClick: () => void };
  };
}

/** Строка над содержимым: назад, название, частые действия и «⋯» с остальными (этап 21). */
export function PageBar({ back, title, onRename, meta, before, children, menu }: Props) {
  const [renaming, setRenaming] = useState(false);
  return (
    <header className="page-bar">
      {before}
      {back !== undefined && (
        <a
          className="button-icon page-back"
          href={back.href}
          aria-label={back.label}
          title={back.label}
        >
          <Icon name="left" />
        </a>
      )}
      <div className="page-bar-title">
        {renaming && onRename !== undefined ? (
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
          <h2 title={title}>{title}</h2>
        )}
        {meta !== undefined && <p className="page-bar-meta">{meta}</p>}
      </div>
      {children !== undefined && <div className="page-bar-tools">{children}</div>}
      {menu !== undefined && (
        <Menu label={menu.label}>
          {(close) => (
            <>
              {menu.renderItems?.(close)}
              {onRename !== undefined && (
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
              )}
              {menu.remove !== undefined && (
                <button
                  type="button"
                  className="menu-item menu-item-danger"
                  onClick={() => {
                    close();
                    menu.remove?.onClick();
                  }}
                >
                  {menu.remove.label}
                </button>
              )}
            </>
          )}
        </Menu>
      )}
    </header>
  );
}
