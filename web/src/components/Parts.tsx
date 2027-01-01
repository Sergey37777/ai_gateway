import { useState, type ReactNode } from "react";
import { Segments } from "./Segments";
import { useNarrow } from "./useNarrow";

type Column = "main" | "side";

export interface Part<T extends string> {
  id: T;
  label: string;
  column: Column;
  content: ReactNode;
}

interface Props<T extends string> {
  /** Название переключателя (у двух колонок — общего, на узком экране). */
  label: string;
  parts: readonly Part<T>[];
  selected: T;
  onSelect: (id: T) => void;
}

const COLUMNS: readonly Column[] = ["main", "side"];

/**
 * Части страницы: в одной колонке — по одной под переключателем, в двух — рядом (на узком экране
 * тоже по одной).
 * Смонтированы всегда все: переключение не теряет набранное и не останавливает плеер.
 */
export function Parts<T extends string>({ label, parts, selected, onSelect }: Props<T>) {
  const narrow = useNarrow("(width < 1100px)");
  const first = (column: Column) => parts.find((part) => part.column === column)?.id ?? null;
  const [shown, setShown] = useState<Record<Column, T | null>>(() => ({
    main: first("main"),
    side: first("side"),
  }));
  const column = parts.find((part) => part.id === selected)?.column;
  if (column !== undefined && shown[column] !== selected) {
    setShown({ ...shown, [column]: selected });
  }
  const columns = COLUMNS.filter((c) => parts.some((part) => part.column === c));

  return (
    <div className={columns.length > 1 ? "parts parts-two" : "parts"}>
      {narrow && parts.length > 1 && (
        <div className="parts-switch">
          <Segments label={label} options={parts} value={selected} onChange={onSelect} />
        </div>
      )}
      {columns.map((c) => {
        const own = parts.filter((part) => part.column === c);
        // часть могла исчезнуть (моделей не стало) — тогда первая из оставшихся
        const visible = own.some((part) => part.id === shown[c]) ? shown[c] : (own[0]?.id ?? null);
        return (
          <div key={c} className={`parts-column parts-${c}`} hidden={narrow && c !== column}>
            {!narrow && own.length > 1 && visible !== null && (
              <div className="parts-switch">
                <Segments
                  label={columns.length === 1 ? label : own.map((part) => part.label).join(" или ")}
                  options={own}
                  value={visible}
                  onChange={onSelect}
                />
              </div>
            )}
            {own.map((part) => (
              <div key={part.id} className={`part part-${part.id}`} hidden={part.id !== visible}>
                {part.content}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
