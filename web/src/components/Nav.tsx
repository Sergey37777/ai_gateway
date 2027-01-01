import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

interface Item<T extends string> {
  id: T;
  label: string;
  /** Вкладка настройки: отделена от рабочих. */
  setup?: boolean;
}

interface Props<T extends string> {
  items: readonly Item<T>[];
  /** Число у названия вкладки: сколько ждёт внимания. */
  counts?: Partial<Record<T, number>>;
  selected: T;
  onSelect: (id: T) => void;
}

/** Вкладки портала: строка, а на узком экране — список под кнопкой с названием открытой. */
export function Nav<T extends string>({ items, counts, selected, onSelect }: Props<T>) {
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const current = items.find((item) => item.id === selected);
  const countOf = (id: T) => counts?.[id] ?? 0;
  const waiting = items.some((item) => item.id !== selected && countOf(item.id) > 0);

  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  return (
    <div
      className="nav"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) close();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next !== null && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <button
        ref={toggleRef}
        type="button"
        className="nav-toggle"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span className="visually-hidden">Меню: </span>
        {current?.label}
        <Icon name="expand" />
        {waiting && <span className="nav-waiting" />}
      </button>
      {open && <div className="nav-shade" onClick={close} />}
      <nav role="tablist" className={open ? "tabs tabs-open" : "tabs"} ref={listRef}>
        {items.map(({ id, label, setup }) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`tab-${id}`}
            className={setup === true ? "tab-setup" : undefined}
            aria-selected={selected === id}
            aria-controls={`panel-${id}`}
            onClick={() => {
              if (open) close();
              onSelect(id);
            }}
          >
            {countOf(id) > 0 ? `${label} (${String(countOf(id))})` : label}
          </button>
        ))}
      </nav>
    </div>
  );
}
