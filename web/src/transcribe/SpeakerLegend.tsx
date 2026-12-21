import { useRef, useState } from "react";
import type { SpeakerData } from "../api/types";
import { speakerColor, speakerName, speakerStats } from "./speakers";

interface Props {
  speakers: SpeakerData;
  /** Сохранение имени (`""` — сброс к «Спикер N»); без него имена не редактируются. */
  onRename?: (label: string, name: string) => void;
}

/** Спикеры записи: цвет, имя (клик — правка), доля речи. */
export function SpeakerLegend({ speakers, onRename }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  // Enter закрывает поле, и браузер может прислать ещё и blur — сохранить надо один раз
  const open = useRef<string | null>(null);
  const stats = speakerStats(speakers);

  const finish = (label: string, save: boolean) => {
    if (open.current !== label) return;
    open.current = null;
    setEditing(null);
    if (save && onRename !== undefined && value.trim() !== (speakers.names[label] ?? "")) {
      onRename(label, value.trim());
    }
  };

  return (
    <section className="speakers" aria-label="Спикеры">
      <span className="muted small">Спикеры</span>
      <ul className="speakers-list">
        {stats.map(({ label, share }) => {
          const name = speakerName(label, speakers.names);
          const color = `speaker-c${String(speakerColor(label))}`;
          return (
            <li key={label} className={`speaker ${color}`}>
              <span className="speaker-dot" aria-hidden="true" />
              {editing === label ? (
                <input
                  className="speaker-input"
                  aria-label={`Имя: ${name}`}
                  autoFocus
                  maxLength={60}
                  placeholder={speakerName(label, {})}
                  value={value}
                  onChange={(event) => {
                    setValue(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") finish(label, true);
                    if (event.key === "Escape") finish(label, false);
                  }}
                  onBlur={() => {
                    finish(label, true);
                  }}
                />
              ) : onRename !== undefined ? (
                <button
                  type="button"
                  className="speaker-name"
                  title="Переименовать"
                  onClick={() => {
                    setValue(speakers.names[label] ?? "");
                    open.current = label;
                    setEditing(label);
                  }}
                >
                  {name}
                </button>
              ) : (
                <span className="speaker-name">{name}</span>
              )}
              <span className="speaker-share muted small tabular">{Math.round(share * 100)}%</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
