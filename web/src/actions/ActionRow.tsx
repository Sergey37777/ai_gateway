import { useState } from "react";
import type { ActionFields, ActionItem, ActionStatus } from "../api/actions";
import { timecode } from "../record/context";
import { recordHash } from "../route";
import { ActionForm } from "./ActionForm";
import { formatDay, isOverdue } from "./board";

export interface RowActions {
  onChange: (item: ActionItem, changes: Partial<ActionFields & { status: ActionStatus }>) => void;
  onDelete: (item: ActionItem) => void;
  /** На странице записи — перемотка плеера; в проекте — `null`, ссылка на запись. */
  onSeek: ((time: number) => void) | null;
}

interface Props extends RowActions {
  item: ActionItem;
  /** Название записи — в списке проекта. */
  record: string | null;
  /** На что похоже предложение. */
  repeat?: { text: string; record: string | null } | undefined;
  owners: readonly string[];
  now: Date;
}

export function ActionRow({
  item,
  record,
  repeat,
  owners,
  now,
  onChange,
  onDelete,
  onSeek,
}: Props) {
  const [editing, setEditing] = useState(false);
  const { status, text, start } = item;
  const proposed = status === "proposed";

  if (editing) {
    return (
      <li className="action">
        <ActionForm
          initial={{
            kind: item.kind,
            text,
            owner: item.owner,
            due: item.due,
            due_date: item.due_date,
          }}
          owners={owners}
          submit={proposed ? "Сохранить и принять" : "Сохранить"}
          onSave={(fields) => {
            setEditing(false);
            onChange(item, proposed ? { ...fields, status: "open" } : fields);
          }}
          onCancel={() => {
            setEditing(false);
          }}
        />
      </li>
    );
  }

  const button = (label: string, action: () => void, main = false) => (
    <button
      type="button"
      className={main ? undefined : "button-secondary"}
      aria-label={`${label} «${text}»`}
      onClick={action}
    >
      {label}
    </button>
  );
  const move = (next: ActionStatus) => () => {
    onChange(item, { status: next });
  };
  const checkable = item.kind === "task" && (status === "open" || status === "done");

  return (
    <li className="action">
      <div className="action-body">
        {checkable ? (
          <label className="action-check">
            <input
              type="checkbox"
              checked={status === "done"}
              onChange={move(status === "done" ? "open" : "done")}
            />
            <span className="action-text">{text}</span>
          </label>
        ) : (
          <p className="action-text">
            {proposed && item.kind === "decision" && <span className="action-kind">Решение</span>}
            {text}
          </p>
        )}
        <div className="action-meta small muted">
          {item.owner !== "" && <span className="action-owner">{item.owner}</span>}
          {item.due !== "" && <span>{item.due}</span>}
          {item.due_date !== null &&
            (isOverdue(item, now) ? (
              <span className="action-overdue">Просрочено: {formatDay(item.due_date, now)}</span>
            ) : (
              <span>{formatDay(item.due_date, now)}</span>
            ))}
          <Source item={item} record={record} start={start} onSeek={onSeek} />
        </div>
        {repeat !== undefined && (
          <p className="action-repeat small">
            Похоже на «{repeat.text}»{repeat.record !== null && ` — ${repeat.record}`}
          </p>
        )}
      </div>
      <div className="action-buttons">
        {proposed && button("Принять", move("open"), true)}
        {status === "rejected" && button("Вернуть", move("open"))}
        {(proposed || status === "open") &&
          button("Изменить", () => {
            setEditing(true);
          })}
        {proposed && button("Отклонить", move("rejected"))}
        {(status === "open" || status === "done") && button("Убрать", move("rejected"))}
        {/* найденное не удаляется: иначе модель предложит его снова */}
        {status === "rejected" &&
          item.original === "" &&
          button("Удалить", () => {
            onDelete(item);
          })}
      </div>
    </li>
  );
}

/** Откуда пункт: минута записи или название удалённой. */
function Source({
  item,
  record,
  start,
  onSeek,
}: Pick<Props, "item" | "record" | "onSeek"> & { start: number | null }) {
  if (item.source !== "") return <span>Запись «{item.source}» удалена</span>;
  if (item.transcription === null) return null;
  const time = start === null ? null : timecode(start, start >= 3600);
  if (record !== null) {
    const place = start === null ? "" : `?t=${String(start)}`;
    return (
      <span>
        <a href={`${recordHash(item.transcription)}${place}`}>
          {time === null ? record : `${record}, ${time}`}
        </a>
      </span>
    );
  }
  if (time === null || start === null) return null;
  if (onSeek === null) return <span>{time}</span>;
  return (
    <span>
      <button
        type="button"
        className="action-time"
        onClick={() => {
          onSeek(start);
        }}
      >
        {time}
      </button>
    </span>
  );
}
