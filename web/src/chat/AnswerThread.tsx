import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import type { streamChat as defaultStreamChat } from "../api/chat";
import type * as conversationsApi from "../api/conversations";
import { ApiError, userMessage } from "../api/errors";
import type { Conversation, ReasoningEffort, UiModel } from "../api/types";
import { useModelLabel } from "../cloud/label";
import { ErrorBanner } from "../components/ErrorBanner";
import { CloudNotice } from "../record/CloudNotice";
import { contextBudget, DEFAULT_WINDOW } from "../record/context";
import { Composer } from "./Composer";
import { EffortField } from "./EffortField";
import { MessageList } from "./MessageList";
import { fromApiMessages, titleFrom, toApiSettings } from "./persist";
import type { ChatSettings } from "./request";
import type { ChatMessage } from "./state";
import { useChatSession } from "./useChatSession";
import { useConversationSaver, type CreateExtra } from "./useConversationSaver";

export interface AnswerDeps {
  streamChat: typeof defaultStreamChat;
  listConversations: typeof conversationsApi.listConversations;
  getConversation: typeof conversationsApi.getConversation;
  createConversation: typeof conversationsApi.createConversation;
  replaceTail: typeof conversationsApi.replaceTail;
  patchConversation: typeof conversationsApi.patchConversation;
  deleteConversation: typeof conversationsApi.deleteConversation;
}

/** Открытый диалог: сохранённый (по id) или новый вопрос с готовым контекстом. */
export type Opened =
  | { kind: "saved"; id: string }
  | { kind: "new"; question: string; title: string | null; context: string };

interface Props {
  opened: Opened;
  settings: ChatSettings;
  models: UiModel[];
  deps: AnswerDeps;
  /** Запрос к модели: переписка и контекст, по которому она отвечает. */
  buildBody: (
    history: ChatMessage[],
    settings: ChatSettings,
    context: string,
  ) => ChatCompletionCreateParamsStreaming;
  /** Указания проекта (этап 16). */
  instructions?: string;
  /** Привязка нового диалога к тому, о чём спрашивают. */
  link: (context: string) => CreateExtra;
  renderAnswer: (text: string) => ReactNode;
  /** Ссылка из ответа внутри UI; `true` — обработана. */
  onLink: (href: string) => boolean;
  labels: {
    back: string;
    /** Что уйдёт в интернет с облачной моделью. */
    cloud: string;
    /** Модель, в окно которой контекст не помещается: в списке и под ответом. */
    unfit: string;
    unfitNote: string;
  };
  /** Пояснение под перепиской. */
  renderNote?: (context: string) => ReactNode;
  onBack: () => void;
  /** Диалог создан, изменён или удалён — список вопросов устарел. */
  onChanged: () => void;
  onCreated?: (conversation: Conversation) => void;
  onLoaded?: (conversation: Conversation) => void;
}

type Loading = { kind: "ready" } | { kind: "loading" } | { kind: "error"; message: string };

/** Один вопрос с готовым контекстом (к записи, к архиву): ответ, дальше — диалог как в чате. */
export function AnswerThread({
  opened,
  settings,
  models,
  deps,
  buildBody,
  instructions = "",
  link,
  renderAnswer,
  onLink,
  labels,
  renderNote,
  onBack,
  onChanged,
  onCreated,
  onLoaded,
}: Props) {
  const modelLabel = useModelLabel();
  const [context, setContext] = useState(opened.kind === "new" ? opened.context : "");
  const contextRef = useRef(context);
  const settingsRef = useRef(settings);
  const [model, setModel] = useState(settings.model);
  const [effort, setEffort] = useState(settings.reasoningEffort);
  const [loading, setLoading] = useState<Loading>(
    opened.kind === "new" ? { kind: "ready" } : { kind: "loading" },
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const saver = useConversationSaver({
    api: deps,
    onCreated: (conversation) => {
      onChanged();
      onCreated?.(conversation);
    },
    onSaved: onChanged,
    createExtra: () => ({
      ...(opened.kind === "new" && {
        title: opened.title ?? titleFrom(opened.question, false),
      }),
      ...link(contextRef.current),
    }),
  });

  const session = useChatSession({
    streamChat: deps.streamChat,
    buildBody: (history, current) => buildBody(history, current, contextRef.current),
    settings: () => settingsRef.current,
    instructions: () => instructions,
    onApply: (next, action) => {
      if (action.type !== "delta" && action.type !== "usage" && action.type !== "started") {
        saver.sync(next.messages, toApiSettings(settingsRef.current));
      }
    },
  });
  const { state, run, stop, busy } = session;
  const conflict = saver.status.kind === "conflict";

  // действует со следующего вопроса или перегенерации
  const changeModel = (name: string) => {
    settingsRef.current = { ...settingsRef.current, model: name };
    setModel(name);
  };
  const changeEffort = (value: ReasoningEffort | null) => {
    settingsRef.current = { ...settingsRef.current, reasoningEffort: value };
    setEffort(value);
  };
  // контекст подобран под окно первой модели: лишнее Ollama отбросила бы молча
  const fits = (m: UiModel) => context.length <= contextBudget(m.context_length ?? DEFAULT_WINDOW);
  const current = models.find((m) => m.id === model);

  const load = (id: string) => {
    setLoading({ kind: "loading" });
    deps.getConversation(id).then(
      (conversation) => {
        saver.reset(conversation);
        contextRef.current = conversation.context ?? "";
        setContext(contextRef.current);
        const saved = conversation.settings.model;
        if (models.some((m) => m.id === saved)) changeModel(saved);
        changeEffort(conversation.settings.reasoning_effort);
        session.apply({ type: "load", messages: fromApiMessages(conversation.messages, 0) });
        onLoaded?.(conversation);
        setLoading({ kind: "ready" });
      },
      (error: unknown) => {
        setLoading({
          kind: "error",
          message:
            error instanceof ApiError && error.status === 404
              ? "Вопрос не найден — возможно, его удалили"
              : userMessage(error),
        });
      },
    );
  };

  // вопрос задаётся один раз после монтирования; таймер — чтобы проверочное размонтирование
  // StrictMode не отправило его дважды и не остановило
  const startRef = useRef(() => {
    if (opened.kind === "new") run({ type: "send", text: opened.question, images: [] });
    else load(opened.id);
  });
  const stopRef = useRef(stop);
  useEffect(() => {
    stopRef.current = stop;
  });
  useEffect(() => {
    const timer = window.setTimeout(() => {
      startRef.current();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      // уход во время ответа — как «Стоп»: обрезанный ответ сохраняется
      stopRef.current();
    };
  }, []);

  const unsafe = busy || saver.unsaved;
  useEffect(() => {
    if (!unsafe) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [unsafe]);

  const remove = () => {
    const id = saver.conversationId;
    if (id === null) {
      onBack();
      return;
    }
    if (!window.confirm("Удалить вопрос?")) return;
    session.abort();
    deps.deleteConversation(id).then(
      () => {
        onChanged();
        onBack();
      },
      (error: unknown) => {
        setActionError(userMessage(error));
      },
    );
  };

  const reload = () => {
    if (saver.conversationId !== null) load(saver.conversationId);
  };

  // ссылки ответа ведут по UI: один обработчик на всю переписку
  const onAnswerClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const href = event.target.closest("a")?.getAttribute("href");
    if (typeof href === "string" && onLink(href)) event.preventDefault();
  };

  return (
    <div className="record-thread" onClick={onAnswerClick}>
      <div className="record-thread-bar">
        <button type="button" className="button-secondary" onClick={onBack}>
          {labels.back}
        </button>
        {models.length > 0 && loading.kind === "ready" && (
          <div className="question-controls">
            {models.length > 1 && (
              <select
                aria-label="Модель для ответа"
                value={model}
                disabled={busy || conflict}
                onChange={(event) => {
                  changeModel(event.target.value);
                  saver.syncSettings(toApiSettings(settingsRef.current));
                }}
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id} disabled={!fits(m)}>
                    {modelLabel(m.id, m.cloud === true)}
                    {fits(m) ? "" : ` — ${labels.unfit}`}
                  </option>
                ))}
              </select>
            )}
            <EffortField
              model={current}
              value={effort}
              disabled={busy || conflict}
              onChange={(value) => {
                changeEffort(value);
                saver.syncSettings(toApiSettings(settingsRef.current));
              }}
            />
          </div>
        )}
        <button
          type="button"
          className="button-secondary button-quiet-danger"
          aria-label="Удалить вопрос"
          onClick={remove}
        >
          Удалить
        </button>
      </div>
      {loading.kind === "loading" && <p className="muted">Загрузка…</p>}
      {loading.kind === "error" && <ErrorBanner message={loading.message} />}
      {actionError !== null && <ErrorBanner message={actionError} />}
      {loading.kind === "ready" && (
        <>
          <MessageList
            messages={state.messages}
            busy={busy || conflict}
            onEdit={(id, text) => {
              run({ type: "edit", id, text });
            }}
            onRegenerate={() => {
              run({ type: "regenerate" });
            }}
            onVariant={(id, step) => {
              run({ type: "variant", id, step });
            }}
            renderAssistant={(message) => renderAnswer(message.content)}
          />
          {current?.cloud === true && <CloudNotice model={current.id} what={labels.cloud} />}
          {current !== undefined && !fits(current) && (
            <p className="install-bad small">{labels.unfitNote}</p>
          )}
          {renderNote?.(context)}
          {saver.status.kind === "error" && (
            <div className="chat-save-error" role="status">
              <span>Не сохранено: {saver.status.message}</span>
              <button type="button" className="button-secondary" onClick={saver.retry}>
                Повторить сохранение
              </button>
            </div>
          )}
          {conflict && (
            <div className="chat-save-error" role="status">
              <span>Вопрос изменён в другой вкладке</span>
              <button type="button" className="button-secondary" onClick={reload}>
                Загрузить заново
              </button>
            </div>
          )}
          <Composer
            disabled={conflict}
            streaming={busy}
            onSend={(text, images) => {
              run({ type: "send", text, images });
            }}
            onStop={stop}
          />
        </>
      )}
    </div>
  );
}
