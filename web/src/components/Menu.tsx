import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  label: string;
  /** Содержимое; `close` закрывает меню и возвращает фокус на кнопку. */
  children: (close: () => void) => ReactNode;
}

/** Меню «⋯»: под кнопкой, на узком экране — лист снизу. Внутри могут быть и поля. */
export function Menu({ label, children }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    document.getElementById(`${id}-button`)?.focus();
  };

  return (
    <div
      className="menu"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        // ушли табом за пределы меню; `null` — нажали на пустое место внутри
        const next = event.relatedTarget;
        if (next !== null && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        id={`${id}-button`}
        type="button"
        className="button-icon"
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <Icon name="more" />
      </button>
      {open && (
        <>
          <div className="menu-shade" onClick={close} />
          <div
            ref={panelRef}
            id={id}
            className="menu-panel"
            role="group"
            aria-label={label}
            tabIndex={-1}
          >
            {children(close)}
          </div>
        </>
      )}
    </div>
  );
}
