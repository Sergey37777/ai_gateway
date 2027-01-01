import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { userMessage } from "../api/errors";
import { streamChat } from "../api/chat";
import * as conversationsApi from "../api/conversations";
import * as searchApi from "../api/search";
import type { Project } from "../api/projects";
import type { AnswerSource, SearchKind, SearchResult, SearchStatus, UiModel } from "../api/types";
import type { AnswerDeps, Opened } from "../chat/AnswerThread";
import { EffortField } from "../chat/EffortField";
import { useQuestionSettings } from "../chat/questionSettings";
import { useIsCloud, useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { usePolling } from "../history/poll";
import { projectById, projectOf, useProjects } from "../projects/context";
import { ProjectField } from "../projects/ProjectField";
import { ProjectSelect } from "../projects/ProjectSelect";
import { CloudNotice } from "../record/CloudNotice";
import { contextBudget, DEFAULT_WINDOW } from "../record/context";
import { projectHash, searchHash } from "../route";
import { buildSources } from "./context";
import { HitCard } from "./HitCard";
import { IndexState } from "./IndexState";
import { SavedAnswers } from "./SavedAnswers";
import { SearchThread } from "./SearchThread";

type Deps = Pick<typeof searchApi, "searchArchive" | "getSearchStatus"> & AnswerDeps;

interface Props {
  /** Вкладка показана: скрытая сервер не опрашивает, но находки помнит. */
  visible: boolean;
  /** `#search/<id>` — сохранённый ответ; `null` — поиск. */
  answerId?: string | null;
  /** Искать только в этом проекте (страница проекта); иначе — выбор на экране. */
  project?: Project;
  /** Чат-модели шлюза: пусто — только поиск, без ответа модели. */
  models?: UiModel[];
  /** Подмена API в тестах. */
  deps?: Partial<Deps>;
}

const FILTERS: { kind: SearchKind | null; label: string }[] = [
  { kind: null, label: "Всё" },
  { kind: "transcription", label: "Записи" },
  { kind: "document", label: "Документы" },
  { kind: "conversation", label: "Диалоги" },
  { kind: "knowledge", label: "Решения" },
];
const POLL_INTERVAL = 10_000;
/** Предел запроса на сервере. */
const MAX_QUERY = 1000;

type Found = SearchResult & { query: string };

interface Thread {
  key: number;
  /** `null` — вопрос ещё не сохранён. */
  id: string | null;
  opened: Opened;
  sources: AnswerSource[];
  /** Проект нового вопроса: ответ сохранится в него. */
  project: string | null;
}

const NO_MODELS: UiModel[] = [];

/** Поиск по записям, документам, диалогам и базе знаний: своими словами или точным словом (этап 11). */
export function SearchScreen({
  visible,
  answerId = null,
  project: fixed,
  models = NO_MODELS,
  deps,
}: Props) {
  const [api] = useState<Deps>(() => ({ ...searchApi, ...conversationsApi, streamChat, ...deps }));
  const isCloud = useIsCloud();
  const modelLabel = useModelLabel();
  const names = models.map((m) => m.id);
  const { projects, move } = useProjects();
  const [scopeId, setScopeId] = useState<string | null>(null);
  const project = fixed ?? projectById(projects, scopeId);
  const { settings, setModel, setEffort } = useQuestionSettings(names, project?.model ?? null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [answersKey, setAnswersKey] = useState(0);
  const [input, setInput] = useState("");
  const [kind, setKind] = useState<SearchKind | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [now] = useState(() => new Date());

  // адрес сменился: открыть сохранённый ответ или вернуться к поиску
  const [seenAnswer, setSeenAnswer] = useState<string | null>(null);
  if (answerId !== seenAnswer) {
    setSeenAnswer(answerId);
    if (answerId === null) setThread(null);
    else if (thread?.id !== answerId) {
      setThread({
        key: (thread?.key ?? 0) + 1,
        id: answerId,
        opened: { kind: "saved", id: answerId },
        sources: [],
        project: null,
      });
    }
  }
  // ответ прежнего запроса не должен затереть новый
  const requestRef = useRef(0);

  const loadStatus = useCallback(
    () =>
      api.getSearchStatus().then(setStatus, () => {
        // состояние индекса — подсказка: о недоступном сервере скажет сам поиск
      }),
    [api],
  );
  useEffect(() => {
    if (visible) void loadStatus();
  }, [visible, loadStatus]);
  usePolling(
    loadStatus,
    POLL_INTERVAL,
    visible && status !== null && status.indexed < status.total,
  );

  const search = (
    query: string,
    where: SearchKind | null,
    ask = false,
    scope: string | null = project?.id ?? null,
  ) => {
    const request = ++requestRef.current;
    setAsked(query);
    setBusy(true);
    setError(null);
    const body = {
      query,
      ...(where !== null && { kinds: [where] }),
      ...(scope !== null && { project: scope }),
    };
    api.searchArchive(body).then(
      (result) => {
        if (request !== requestRef.current) return;
        setBusy(false);
        setFound({ ...result, query });
        if (ask && result.data.length > 0) answer(query, result, scope);
      },
      (e: unknown) => {
        if (request !== requestRef.current) return;
        setBusy(false);
        setFound(null);
        setError(userMessage(e));
      },
    );
  };

  /** Вопрос модели по найденному; уточнения пойдут по тем же фрагментам. */
  const answer = (question: string, result: SearchResult, scope: string | null) => {
    const size = models.find((m) => m.id === settings.model)?.context_length ?? DEFAULT_WINDOW;
    const { sources, context } = buildSources(result.data, contextBudget(size));
    setThread((current) => ({
      key: (current?.key ?? 0) + 1,
      id: null,
      opened: { kind: "new", question, title: null, context },
      sources,
      project: scope,
    }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const query = input.trim();
    if (query !== "") search(query, kind);
  };

  // модель настроена и отвечала, а этот запрос обработать не смогла (или векторы ещё считаются)
  const wordsOnly =
    found?.mode === "words" &&
    status !== null &&
    status.enabled &&
    status.available &&
    status.indexed > 0;

  const openKey = useRef<number | null>(null);
  useEffect(() => {
    openKey.current = thread?.key ?? null;
  });
  const reloadAnswers = useCallback(() => {
    setAnswersKey((key) => key + 1);
  }, []);

  if (thread !== null) {
    const saved = projectOf(projects, "conversation", thread.id);
    const owner = saved ?? projectById(projects, thread.project);
    return (
      <div className="history search">
        {fixed === undefined && thread.id !== null && (
          <ProjectField kind="conversation" id={thread.id} />
        )}
        <SearchThread
          key={thread.key}
          opened={thread.opened}
          sources={thread.sources}
          settings={settings}
          models={models}
          deps={api}
          instructions={owner?.instructions ?? ""}
          onBack={() => {
            setThread(null);
            if (answerId !== null) window.location.hash = "search";
          }}
          onChanged={reloadAnswers}
          onCreated={({ id }) => {
            if (thread.project !== null) {
              void move([{ kind: "conversation", id }], thread.project);
            }
            setThread((current) =>
              current === null || current.key !== thread.key ? current : { ...current, id },
            );
            // пока вопрос сохранялся, могли уйти к поиску или на другую вкладку: не возвращаем
            if (openKey.current === thread.key && window.location.hash.startsWith("#search")) {
              window.location.replace(searchHash(id));
            }
          }}
        />
      </div>
    );
  }

  return (
    <div className="history search">
      <form className="search-form" onSubmit={submit}>
        <div className="history-search">
          <input
            type="search"
            aria-label="Что найти"
            placeholder="Где мы обсуждали сроки запуска?"
            maxLength={MAX_QUERY}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
            }}
          />
        </div>
        <button type="submit" disabled={input.trim() === ""}>
          Найти
        </button>
        {names.length > 0 && (
          <button
            type="button"
            className="button-secondary"
            disabled={busy || input.trim() === ""}
            onClick={() => {
              search(input.trim(), kind, true);
            }}
          >
            Спросить модель
          </button>
        )}
      </form>
      <div className="search-bar">
        <fieldset className="search-filter">
          <legend className="visually-hidden">Где искать</legend>
          {FILTERS.map((option) => (
            <label key={option.label}>
              <input
                type="radio"
                name="search-kind"
                checked={kind === option.kind}
                onChange={() => {
                  setKind(option.kind);
                  if (asked !== null) search(asked, option.kind);
                }}
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        {fixed === undefined && (
          <ProjectSelect
            value={project?.id ?? null}
            none="Весь архив"
            onChange={(id) => {
              setScopeId(id);
              if (asked !== null) search(asked, kind, false, id);
            }}
          />
        )}
        {names.length > 0 && (
          <div className="question-controls">
            {names.length > 1 && (
              <select
                aria-label="Модель для ответа"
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
      {isCloud(settings.model) && (
        <CloudNotice model={settings.model} what="при вопросе модели найденные фрагменты" />
      )}
      {/* счёт — по всему архиву: у проекта он нужен, только пока объясняет пропуски */}
      {status !== null &&
        (fixed === undefined || !status.available || status.indexed < status.total) && (
          <IndexState status={status} />
        )}
      {project === null ? (
        <SavedAnswers
          list={api.listConversations}
          reloadKey={answersKey}
          compact={found !== null && found.data.length > 0}
        />
      ) : (
        fixed === undefined && (
          <p className="small">
            <a className="search-project" href={projectHash(project.id)}>
              Прежние вопросы и материалы проекта «{project.name}»
            </a>
          </p>
        )
      )}

      {error !== null && asked !== null && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            search(asked, kind);
          }}
        />
      )}
      {wordsOnly && (
        <p className="muted small">Модель поиска не ответила — искал только по словам.</p>
      )}
      <div aria-live="polite" aria-busy={busy}>
        {busy && found === null && <p className="muted">Ищу…</p>}
        {found !== null && found.data.length === 0 && (
          <div className="history-empty">
            <p className="history-empty-title">Ничего не нашлось по запросу «{found.query}»</p>
          </div>
        )}
        {found !== null && found.data.length > 0 && (
          <ul className={busy ? "history-list search-stale" : "history-list"}>
            {found.data.map((hit) => (
              <li
                key={[hit.kind, hit.id, hit.start, hit.char_start, hit.message, hit.text].join("|")}
              >
                <HitCard hit={hit} now={now} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
