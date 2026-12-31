import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { streamChat } from "../api/chat";
import * as conversationsApi from "../api/conversations";
import { isAbortError, userMessage } from "../api/errors";
import type { ConversationItem, Transcription, UiModel } from "../api/types";
import { EffortField } from "../chat/EffortField";
import { useQuestionSettings } from "../chat/questionSettings";
import { useIsCloud, useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatDate } from "../history/format";
import { projectOf, useProjects } from "../projects/context";
import { CloudNotice } from "./CloudNotice";
import { contextBudget, DEFAULT_WINDOW, transcriptLines } from "./context";
import { RecordThread, type Opened, type RecordDeps } from "./RecordThread";
import { prepareContext, SUMMARY, TASKS } from "./request";

interface Props {
  record: { id: string; title: string };
  result: Transcription;
  /** Чат-модели шлюза (не пусто). */
  models: UiModel[];
  onSeek: ((time: number) => void) | null;
  /** Подмена API в тестах. */
  deps?: Partial<RecordDeps>;
}

interface Asked {
  question: string;
  title: string | null;
}

/** Что повторить по «Повторить»: список вопросов или сам вопрос. */
type Failure = { message: string } & ({ asked: Asked } | { before: string | undefined });

type Mode =
  | { kind: "list" }
  | { kind: "preparing"; part: number; count: number }
  | { kind: "thread"; key: number; opened: Opened };

/** Заметки по длинным записям: второй вопрос не заставляет модель читать запись заново. */
const contexts = new Map<string, string>();

/** «Спросить о записи»: конспект, решения и задачи, свои вопросы и список прежних (этап 9). */
export function RecordQuestions({ record, result, models, onSeek, deps }: Props) {
  const [api] = useState<RecordDeps>(() => ({ streamChat, ...conversationsApi, ...deps }));
  const isCloud = useIsCloud();
  const modelLabel = useModelLabel();
  const names = models.map((m) => m.id);
  const project = projectOf(useProjects().projects, "transcription", record.id);
  const { settings, setModel, setEffort } = useQuestionSettings(names, project?.model ?? null);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [draft, setDraft] = useState("");
  const [items, setItems] = useState<ConversationItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [now] = useState(() => new Date());
  const keyRef = useRef(0);
  const requestRef = useRef(0);
  const preparing = useRef<AbortController | null>(null);

  const { listConversations } = api;
  const load = useCallback(
    (before?: string) => {
      const request = ++requestRef.current;
      listConversations({
        transcription: record.id,
        ...(before !== undefined && { before }),
      }).then(
        (page) => {
          if (request !== requestRef.current) return;
          setItems((current) => (before === undefined ? page.data : [...current, ...page.data]));
          setNext(page.next);
        },
        (e: unknown) => {
          if (request !== requestRef.current) return;
          setError({ message: userMessage(e), before });
        },
      );
    },
    [listConversations, record.id],
  );
  useEffect(() => {
    load();
  }, [load]);
  useEffect(
    () => () => {
      preparing.current?.abort();
    },
    [],
  );

  const open = (opened: Opened) => {
    keyRef.current += 1;
    // вопрос задан; при «Стоп» и ошибке подготовки он остаётся в поле
    if (opened.kind === "new") setDraft("");
    setMode({ kind: "thread", key: keyRef.current, opened });
  };

  const ask = ({ question, title }: Asked) => {
    setError(null);
    const model = models.find((m) => m.id === settings.model) ?? {
      id: settings.model,
      kind: "chat" as const,
    };
    const window = model.context_length ?? DEFAULT_WINDOW;
    const budget = contextBudget(window);
    // правка текста, имена спикеров и другая модель — другой контекст
    const key = JSON.stringify([record.id, result.revision, result.speakers, model.id, budget]);
    const ready = contexts.get(key);
    if (ready !== undefined) {
      open({ kind: "new", question, title, context: ready });
      return;
    }
    const controller = new AbortController();
    preparing.current = controller;
    prepareContext({
      title: record.title,
      lines: transcriptLines(result),
      budget,
      model,
      stream: api.streamChat,
      signal: controller.signal,
      onPart: (part, count) => {
        setMode({ kind: "preparing", part, count });
      },
    }).then(
      (context) => {
        if (controller.signal.aborted) return;
        contexts.set(key, context);
        open({ kind: "new", question, title, context });
      },
      (e: unknown) => {
        if (controller.signal.aborted || isAbortError(e)) return;
        setMode({ kind: "list" });
        setError({ message: userMessage(e), asked: { question, title } });
      },
    );
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const question = draft.trim();
    if (question !== "") ask({ question, title: null });
  };

  return (
    <section className="sheet record-questions" aria-label="Спросить о записи">
      <div className="sheet-head">
        <h3>Спросить о записи</h3>
        {mode.kind === "list" && (
          <div className="question-controls">
            {names.length > 1 && (
              <select
                aria-label="Модель для вопроса"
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
            <EffortField
              model={models.find((m) => m.id === settings.model)}
              value={settings.reasoningEffort}
              onChange={setEffort}
            />
          </div>
        )}
      </div>

      {error !== null && (
        <ErrorBanner
          message={error.message}
          onRetry={() => {
            setError(null);
            if ("asked" in error) ask(error.asked);
            else load(error.before);
          }}
        />
      )}

      {mode.kind === "preparing" && (
        <div className="progress">
          <p className="progress-label" aria-live="polite">
            Запись длинная, читаю по частям: {mode.part} из {mode.count}
          </p>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              preparing.current?.abort();
              setMode({ kind: "list" });
            }}
          >
            Стоп
          </button>
        </div>
      )}

      {mode.kind === "thread" && (
        <RecordThread
          key={mode.key}
          record={{ ...record, duration: result.duration }}
          opened={mode.opened}
          settings={settings}
          models={models}
          deps={api}
          instructions={project?.instructions ?? ""}
          onSeek={onSeek}
          onBack={() => {
            setMode({ kind: "list" });
          }}
          onChanged={() => {
            load();
          }}
        />
      )}

      {mode.kind === "list" && (
        <>
          {isCloud(settings.model) && <CloudNotice model={settings.model} />}
          <form className="record-ask" onSubmit={submit}>
            <button
              type="button"
              onClick={() => {
                ask({ question: SUMMARY, title: "Конспект" });
              }}
            >
              Конспект
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                ask({ question: TASKS, title: "Решения и задачи" });
              }}
            >
              Решения и задачи
            </button>
            <input
              type="text"
              aria-label="Вопрос о записи"
              placeholder="Свой вопрос: что решили про сроки?"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
            />
            <button type="submit" className="button-secondary" disabled={draft.trim() === ""}>
              Спросить
            </button>
          </form>
          {items.length > 0 && (
            <ul className="record-question-list">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="record-question"
                    onClick={() => {
                      open({ kind: "saved", id: item.id });
                    }}
                  >
                    <span>{item.title}</span>
                    <span className="muted small">{formatDate(item.updated_at, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {next !== null && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                load(next);
              }}
            >
              Показать ещё
            </button>
          )}
        </>
      )}
    </section>
  );
}
