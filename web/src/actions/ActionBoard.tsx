import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionFields, ActionItem, ActionScope, Board } from "../api/actions";
import { userMessage } from "../api/errors";
import type { UiModel } from "../api/types";
import { useQuestionSettings } from "../chat/questionSettings";
import { useIsCloud, useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { CloudNotice } from "../record/CloudNotice";
import { ActionForm } from "./ActionForm";
import { ActionRow, type RowActions } from "./ActionRow";
import { ownersOf, repeats, sections, unclearItems } from "./board";
import { useActions, type ActionsValue } from "./context";
import { unlike, type Alike } from "./meaning";

interface Props {
  scope: ActionScope;
  /** Чат-модели шлюза: пусто — только вручную. */
  models: readonly UiModel[];
  /** Модель проекта. */
  preferred?: string | null;
  /** Имена и термины проекта. */
  hint?: string;
  /** Меняется вместе с составом проекта или именами спикеров: список перечитывается. */
  contents?: string;
  onSeek?: ((time: number) => void) | null;
}

const EVERYONE = "all";
const NEW: ActionFields = { kind: "task", text: "", owner: "", due: "", due_date: null };

/** Задачи и решения проекта или записи: поиск, подтверждение, список (этап 17). */
export function ActionBoard(props: Props) {
  const actions = useActions();
  if (actions === null) return null;
  return <Loaded key={`${props.scope.kind}:${props.scope.id}`} {...props} actions={actions} />;
}

function Loaded({
  scope,
  models,
  preferred = null,
  hint = "",
  contents = "",
  onSeek = null,
  actions,
}: Props & { actions: ActionsValue }) {
  const { api, run, outcome, version, compare } = actions;
  const { kind, id } = scope;
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [now] = useState(() => new Date());
  // ответ, запрошенный до местного изменения, его не знает и не должен затереть
  const requestRef = useRef(0);

  const load = useCallback(() => {
    const request = ++requestRef.current;
    api.getBoard({ kind, id }).then(
      (fresh) => {
        if (request === requestRef.current) setBoard(fresh);
      },
      (e: unknown) => {
        if (request === requestRef.current) setError(userMessage(e));
      },
    );
  }, [api, kind, id]);
  // просмотрена ещё запись или сменился состав проекта — список перечитывается
  const wanted = `${String(version)}:${contents}`;
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (loadedFor.current === wanted) return;
    loadedFor.current = wanted;
    load();
  }, [load, wanted]);

  const [alike, setAlike] = useState<Alike>(() => unlike);
  useEffect(() => {
    const pairs = unclearItems(board?.items ?? []);
    if (pairs.length === 0) return undefined;
    let current = true;
    void compare(pairs).then((found) => {
      if (current) setAlike(() => found);
    });
    return () => {
      current = false;
    };
  }, [board, compare]);

  /** Сохраняет и показывает то, что вернул сервер. */
  const change = (
    save: () => Promise<unknown>,
    update: (items: ActionItem[]) => ActionItem[] = (items) => items,
  ) => {
    setError(null);
    save().then(
      () => {
        setBoard((current) => current && { ...current, items: update(current.items) });
        load();
      },
      (e: unknown) => {
        setError(userMessage(e));
      },
    );
  };

  if (board === null) {
    return (
      <section className="sheet actions" aria-label="Задачи и решения">
        <h3>Задачи и решения</h3>
        {error === null ? (
          <p className="muted">Загрузка…</p>
        ) : (
          <ErrorBanner
            message={error}
            onRetry={() => {
              setError(null);
              load();
            }}
          />
        )}
      </section>
    );
  }

  const { items, records } = board;
  const owners = ownersOf(items);
  // выбранный ответственный мог остаться без задач
  const chosen = owner !== null && owners.includes(owner) ? owner : null;
  const shown = sections(items, chosen);
  const repeated = repeats(items, alike);
  const fresh = shown.proposed.filter((item) => !repeated.has(item.id));
  const again = shown.proposed.filter((item) => repeated.has(item.id));
  const titles = new Map(records.map((record) => [record.id, record.title]));
  const titleOf = (item: ActionItem) =>
    kind === "project" && item.transcription !== null
      ? (titles.get(item.transcription) ?? "Запись")
      : null;

  const setAll = (group: readonly ActionItem[], status: "open" | "rejected") => {
    const ids = group.map((item) => item.id);
    change(
      () => api.setActionsStatus(ids, status),
      (all) => all.map((item) => (ids.includes(item.id) ? { ...item, status } : item)),
    );
  };
  const row: RowActions = {
    onSeek,
    onChange: (item, changes) => {
      change(
        () => api.updateAction(item.id, changes),
        (all) => all.map((known) => (known.id === item.id ? { ...known, ...changes } : known)),
      );
    },
    onDelete: (item) => {
      change(
        () => api.deleteAction(item.id),
        (all) => all.filter((known) => known.id !== item.id),
      );
    },
  };
  const list = (label: string, group: readonly ActionItem[]) => (
    <ul className="action-list" aria-label={label}>
      {group.map((item) => {
        const other = repeated.get(item.id);
        return (
          <ActionRow
            key={item.id}
            item={item}
            record={titleOf(item)}
            repeat={other && { text: other.text, record: titleOf(other) }}
            owners={owners}
            now={now}
            {...row}
          />
        );
      })}
    </ul>
  );

  const mine = (ids: readonly string[]) => ids.some((one) => titles.has(one));
  const { proposed, open, decisions, done, rejected } = shown;

  return (
    <section className="sheet actions" aria-label="Задачи и решения">
      <div className="sheet-head">
        <h3>Задачи и решения</h3>
        <div className="question-controls">
          {owners.length > 1 && (
            <select
              aria-label="Чьи задачи"
              value={chosen === null ? EVERYONE : `=${chosen}`}
              onChange={(event) => {
                const { value } = event.target;
                setOwner(value === EVERYONE ? null : value.slice(1));
              }}
            >
              <option value={EVERYONE}>Задачи всех</option>
              {owners.map((name) => (
                <option key={name} value={`=${name}`}>
                  {name === "" ? "Без ответственного" : name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="button-secondary"
            aria-expanded={adding}
            onClick={() => {
              setAdding((value) => !value);
            }}
          >
            Добавить
          </button>
        </div>
      </div>

      {models.length > 0 && (
        <ScanControls
          actions={actions}
          board={board}
          single={kind === "transcription"}
          models={models}
          preferred={preferred}
          hint={hint}
        />
      )}
      {run === null && outcome !== null && mine(outcome.ids) && (
        <>
          {outcome.problems.map((problem) => (
            <p key={problem} className="small install-bad" role="alert">
              {problem}
            </p>
          ))}
          {outcome.problems.length === 0 && outcome.found === 0 && (
            <p className="muted small" role="status">
              Нового не нашлось
            </p>
          )}
        </>
      )}
      {error !== null && <ErrorBanner message={error} />}
      {adding && (
        <ActionForm
          initial={{ ...NEW, owner: chosen ?? "" }}
          owners={owners}
          submit="Сохранить"
          onSave={(fields) => {
            setAdding(false);
            change(() => api.createAction({ kind, id }, fields));
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      )}

      {items.length === 0 && (
        <p className="muted small">
          Модель выпишет из расшифровки, кто что обещал и о чём договорились. В список попадёт
          только то, что вы примете.
        </p>
      )}
      {proposed.length > 0 && (
        <div className="action-group action-proposed">
          <div className="action-group-head">
            <h4>Предложено: {proposed.length}</h4>
            {fresh.length > 0 && (
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  setAll(fresh, "open");
                }}
              >
                Принять все ({fresh.length})
              </button>
            )}
            {again.length > 0 && (
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  setAll(again, "rejected");
                }}
              >
                Отклонить повторы ({again.length})
              </button>
            )}
          </div>
          {list("Предложено", proposed)}
        </div>
      )}
      {open.length > 0 && (
        <div className="action-group">
          <h4>Открытые задачи: {open.length}</h4>
          {list("Открытые задачи", open)}
        </div>
      )}
      {decisions.length > 0 && (
        <div className="action-group">
          <h4>Решения: {decisions.length}</h4>
          {list("Решения", decisions)}
        </div>
      )}
      {done.length > 0 && (
        <details className="action-group">
          <summary>Выполнено: {done.length}</summary>
          {list("Выполнено", done)}
        </details>
      )}
      {rejected.length > 0 && (
        <details className="action-group">
          <summary>Убрано: {rejected.length}</summary>
          {list("Убрано", rejected)}
        </details>
      )}
    </section>
  );
}

interface ScanProps {
  actions: ActionsValue;
  board: Board;
  /** Список одной записи, а не проекта. */
  single: boolean;
  models: readonly UiModel[];
  preferred: string | null;
  hint: string;
}

/** Кнопка поиска с выбором модели, а во время поиска — ход и «Стоп». */
function ScanControls({ actions, board, single, models, preferred, hint }: ScanProps) {
  const { run, start, stop } = actions;
  const isCloud = useIsCloud();
  const modelLabel = useModelLabel();
  const names = models.map((m) => m.id);
  const { settings, setModel } = useQuestionSettings(names, preferred);
  const { records } = board;

  if (records.length === 0) {
    return single ? null : (
      <p className="muted small">
        Готовых записей в проекте нет — добавьте их, и задачи можно будет найти автоматически.
      </p>
    );
  }
  if (run !== null) {
    const here = run.ids.some((id) => records.some((record) => record.id === id));
    return (
      <div className="progress">
        <p className="progress-label" aria-live="polite">
          {here
            ? `Ищу в «${run.title}»` +
              (run.ids.length > 1 ? ` — ${String(run.number)} из ${String(run.ids.length)}` : "") +
              (run.parts > 1 ? `, часть ${String(run.part)} из ${String(run.parts)}` : "")
            : "Идёт поиск задач в других записях"}
        </p>
        <button type="button" className="button-secondary" onClick={stop}>
          Стоп
        </button>
      </div>
    );
  }

  const unseen = records.filter((record) => record.scanned_at === null);
  const targets = unseen.length > 0 ? unseen : records;
  const count = `(${String(targets.length)})`;
  const label = single
    ? unseen.length > 0
      ? "Найти задачи и решения"
      : "Проверить заново"
    : unseen.length > 0
      ? `Найти в новых записях ${count}`
      : `Проверить все заново ${count}`;
  return (
    <>
      <div className="question-controls">
        <button
          type="button"
          className={unseen.length > 0 ? undefined : "button-secondary"}
          onClick={() => {
            const model = models.find((m) => m.id === settings.model);
            if (model !== undefined) start({ records: targets, model, hint });
          }}
        >
          {label}
        </button>
        {names.length > 1 && (
          <select
            aria-label="Модель для поиска задач"
            value={settings.model}
            onChange={(event) => {
              setModel(event.target.value);
            }}
          >
            {names.map((name) => (
              <option key={name} value={name}>
                {modelLabel(name)}
              </option>
            ))}
          </select>
        )}
      </div>
      {isCloud(settings.model) && <CloudNotice model={settings.model} />}
    </>
  );
}
