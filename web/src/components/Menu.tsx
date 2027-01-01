import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  label: string;
  /** Подпись на самой кнопке: меню частого действия, а не «⋯». */
  text?: string;
  /** Содержимое; `close` закрывает меню и возвращает фокус на кнопку. */
  children: (close: () => void) => ReactNode;
}

/** Меню «⋯»: под кнопкой, на узком экране — лист снизу. Внутри могут быть и поля. */
export function Menu({ label, text, children }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    panelRef.current?.focus();
    // нажатие мимо закрывает меню и срабатывает само: вкладка открывается сразу
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("pointerdown", onPress);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    document.getElementById(`${id}-button`)?.focus();
  };

  return (
    <div
      ref={rootRef}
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
        className={text === undefined ? "button-icon" : "button-secondary menu-button"}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        {text === undefined ? (
          <Icon name="more" />
        ) : (
          <>
            <Icon name="plus" />
            {text}
          </>
        )}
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
