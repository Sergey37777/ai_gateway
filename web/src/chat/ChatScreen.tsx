import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { streamChat as defaultStreamChat } from "../api/chat";
import * as conversationsApi from "../api/conversations";
import { ApiError, userMessage } from "../api/errors";
import { searchWeb as defaultSearchWeb } from "../api/web";
import { useModelLabel } from "../cloud/label";
import type { ApiChatSettings, Conversation, ConversationItem } from "../api/types";
import { Dialog } from "../components/Dialog";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { reveal } from "../components/reveal";
import { conversationHash } from "../route";
import type { ScreenProps } from "../screen";
import { AgentAccess } from "../connect/AgentAccess";
import { projectById, projectOf, useProjects } from "../projects/context";
import { ProjectField } from "../projects/ProjectField";
import { ProjectSelect } from "../projects/ProjectSelect";
import { ChatBar } from "./ChatBar";
import { ChatSettings } from "./ChatSettings";
import { Composer } from "./Composer";
import { ConversationList } from "./ConversationList";
import { DraftStore } from "./drafts";
import { ImportButton } from "./ImportButton";
import { MessageList } from "./MessageList";
import { fromApiMessages, fromApiSettings, toApiSettings } from "./persist";
import { buildRequest, type ChatSettings as RequestSettings } from "./request";
import { EMPTY_SETTINGS, parseMaxTokens, parseTemperature, type SettingsDraft } from "./settings";
import { readStoredSettings, storeSettings } from "./storedSettings";
import type { ChatAction } from "./state";
import { useChatSession } from "./useChatSession";
import { useConversationSaver } from "./useConversationSaver";
import { useScrollEdges } from "./useScrollEdges";
import { webLookup } from "./web/lookup";
import { WebNote, WebToggle } from "./web/WebToggle";

interface Deps {
  streamChat?: typeof defaultStreamChat;
  searchWeb?: typeof defaultSearchWeb;
  listConversations?: typeof conversationsApi.listConversations;
  getConversation?: typeof conversationsApi.getConversation;
  createConversation?: typeof conversationsApi.createConversation;
  replaceTail?: typeof conversationsApi.replaceTail;
  patchConversation?: typeof conversationsApi.patchConversation;
  deleteConversation?: typeof conversationsApi.deleteConversation;
}

interface Props extends ScreenProps {
  /** `#chat/<id>` — сохранённый диалог; `null` — новый. */
  conversationId: string | null;
  /** `?m=…` — показать это сообщение (переход из поиска). */
  messageAt?: number | null;
  /** Вкладка показана: при показе список диалогов перечитывается. */
  visible: boolean;
  /** Подмена API в тестах. */
  deps?: Deps;
}

type Loading =
  | { kind: "ready" }
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "error"; message: string };

/** Меняют только ответ, который ещё не готов. */
const TRANSIENT: ReadonlySet<ChatAction["type"]> = new Set([
  "delta",
  "usage",
  "started",
  "lookup",
  "found",
]);

function hashFor(id: string | null): string {
  return id === null ? "#chat" : conversationHash(id);
}

export function ChatScreen({
  config,
  onDirtyChange,
  conversationId,
  messageAt = null,
  visible,
  deps,
}: Props) {
  const api = {
    ...conversationsApi,
    streamChat: defaultStreamChat,
    searchWeb: defaultSearchWeb,
    ...deps,
  };
  const models = config.models.filter((m) => m.kind === "chat");
  const firstModel = models[0]?.id ?? "";
  const modelLabel = useModelLabel();
  const { projects, targets, setTarget, move } = useProjects();
  const newProject = targets.conversation;
  const [initial] = useState(() => readStoredSettings());
  const [model, setModel] = useState(() =>
    initial !== null && models.some((m) => m.id === initial.model) ? initial.model : firstModel,
  );
  const [draft, setDraft] = useState<SettingsDraft>(initial?.draft ?? EMPTY_SETTINGS);
  // в новом диалоге выключено: в интернет портал ходит только по явной просьбе
  const [webSearch, setWebSearch] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  const [loading, setLoading] = useState<Loading>({ kind: "ready" });
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [items, setItems] = useState<ConversationItem[] | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drafts] = useState(() => new DraftStore());
  // черновик поля ввода и отметки в списке; `key` меняется с каждым открытым диалогом
  const [composer, setComposer] = useState(() => ({
    key: 0,
    draft: drafts.get(null),
    marked: drafts.marked(),
  }));
  // какой диалог сейчас на экране (null — новый); смена пропа сравнивается с ним
  const openIdRef = useRef<string | null>(null);
  const settingsRef = useRef<RequestSettings>({
    model,
    systemPrompt: draft.systemPrompt,
    temperature: parseTemperature(draft.temperature),
    maxTokens: parseMaxTokens(draft.maxTokens),
    reasoningEffort: draft.reasoningEffort === "" ? null : draft.reasoningEffort,
  });

  const saver = useConversationSaver({
    api,
    onCreated: (conversation) => {
      // пока диалог создавался, могли набирать следующее сообщение
      drafts.move(null, conversation.id);
      openIdRef.current = conversation.id;
      setTitle(conversation.title);
      setItems((current) => [
        {
          id: conversation.id,
          title: conversation.title,
          model: conversation.settings.model,
          message_count: conversation.message_count,
          created_at: conversation.created_at,
          updated_at: conversation.updated_at,
          document_id: conversation.document_id,
          quote: conversation.quote,
        },
        ...(current ?? []).filter((item) => item.id !== conversation.id),
      ]);
      if (newProject !== null) {
        void move([{ kind: "conversation", id: conversation.id }], newProject);
        // следующий новый диалог — снова без проекта
        setTarget("conversation", null);
      }
      // адрес диалога без перезагрузки: экран уже показывает этот диалог
      window.location.replace(conversationHash(conversation.id));
    },
    onSaved: ({ id, updated_at: updatedAt }) => {
      setItems((current) => {
        if (current === null) return current;
        const found = current.find((item) => item.id === id);
        if (found === undefined) return current;
        return [{ ...found, updated_at: updatedAt }, ...current.filter((item) => item.id !== id)];
      });
    },
  });

  // выбранную модель могли удалить, а первая — только что появиться (вкладка «Модели»)
  const available = (id: string) => (models.some((m) => m.id === id) ? id : firstModel);
  const currentSettings = (): RequestSettings => ({
    ...settingsRef.current,
    model: available(settingsRef.current.model),
  });
  const apiSettings = (): ApiChatSettings => toApiSettings(currentSettings());

  const session = useChatSession({
    streamChat: api.streamChat,
    buildBody: buildRequest,
    settings: currentSettings,
    instructions: () => {
      const id = openIdRef.current;
      const project =
        id === null ? projectById(projects, newProject) : projectOf(projects, "conversation", id);
      return project?.instructions ?? "";
    },
    lookup: () =>
      config.web_search === true && settingsRef.current.webSearch === true
        ? webLookup(api.streamChat, api.searchWeb)
        : null,
    onApply: (next, action) => {
      // дельты стрима не меняют сохраняемое (стримящийся ответ не пишется) — не пересчитываем план
      if (!TRANSIENT.has(action.type)) {
        saver.sync(next.messages, apiSettings());
      }
    },
  });
  const { state, stateRef, apply, run, stop } = session;
  const busy = session.busy;
  const conflict = saver.status.kind === "conflict";

  useEffect(() => {
    onDirtyChange(busy || saver.unsaved);
  }, [busy, saver.unsaved, onDirtyChange]);

  // вкладку снова показали — список диалогов перечитывается (изменения с других устройств)
  const [shownVisible, setShownVisible] = useState(visible);
  if (visible !== shownVisible) {
    setShownVisible(visible);
    if (visible) setReloadKey((key) => key + 1);
  }

  const changeSettings = (nextModel: string, nextDraft: SettingsDraft) => {
    settingsRef.current = {
      ...settingsRef.current,
      model: nextModel,
      systemPrompt: nextDraft.systemPrompt,
      temperature: parseTemperature(nextDraft.temperature),
      maxTokens: parseMaxTokens(nextDraft.maxTokens),
      reasoningEffort: nextDraft.reasoningEffort === "" ? null : nextDraft.reasoningEffort,
    };
    setModel(nextModel);
    setDraft(nextDraft);
    storeSettings(apiSettings());
    saver.syncSettings(apiSettings());
  };

  const changeWebSearch = (value: boolean) => {
    settingsRef.current = { ...settingsRef.current, webSearch: value };
    setWebSearch(value);
    saver.syncSettings(apiSettings());
  };

  /** Модель проекта — новому диалогу: моделью остальных вопросов она не становится. */
  const applyProjectModel = () => {
    const wanted = projectById(projects, newProject)?.model ?? null;
    if (wanted === null || !models.some((m) => m.id === wanted)) return;
    settingsRef.current = { ...settingsRef.current, model: wanted };
    setModel(wanted);
  };
  const onNewProject = useEffectEvent(() => {
    if (openIdRef.current === null && stateRef.current.messages.length === 0) applyProjectModel();
  });
  useEffect(() => {
    if (newProject !== null) onNewProject();
  }, [newProject]);

  /** Показать диалог: сообщения, настройки, снимок для сохранения. */
  const show = (conversation: Conversation | null) => {
    openIdRef.current = conversation?.id ?? null;
    setComposer(({ key }) => ({
      key: key + 1,
      draft: drafts.get(openIdRef.current),
      marked: drafts.marked(),
    }));
    saver.reset(conversation);
    setTitle(conversation?.title ?? null);
    setActionError(null);
    setSidebarOpen(false);
    if (conversation === null) {
      setNotice(null);
      settingsRef.current = { ...settingsRef.current, webSearch: false };
      setWebSearch(false);
      applyProjectModel();
      apply({ type: "load", messages: [] });
      return;
    }
    const restored = fromApiSettings(conversation.settings);
    const found = models.some((m) => m.id === restored.model);
    setNotice(found ? null : `Модель ${restored.model} недоступна, выбрана ${firstModel}`);
    const nextModel = found ? restored.model : firstModel;
    settingsRef.current = {
      model: nextModel,
      systemPrompt: restored.draft.systemPrompt,
      temperature: parseTemperature(restored.draft.temperature),
      maxTokens: parseMaxTokens(restored.draft.maxTokens),
      reasoningEffort:
        restored.draft.reasoningEffort === "" ? null : restored.draft.reasoningEffort,
      webSearch: conversation.settings.web_search === true,
    };
    setWebSearch(conversation.settings.web_search === true);
    setModel(nextModel);
    setDraft(restored.draft);
    apply({ type: "load", messages: fromApiMessages(conversation.messages, 0) });
  };

  /** Открыть диалог `target`: остановить стрим, дождаться сохранения прежнего, загрузить. */
  const switchTo = (target: string | null, isCancelled: () => boolean) => {
    void (async () => {
      if (target !== null) setLoading({ kind: "loading" });
      if (target !== openIdRef.current) {
        if (stateRef.current.streamingId !== null) stop();
        const saved = await saver.flush();
        if (isCancelled()) return;
        if (!saved && !window.confirm("Есть несохранённые изменения. Всё равно уйти?")) {
          // остаёмся: адрес возвращается к открытому диалогу
          setLoading({ kind: "ready" });
          window.location.replace(hashFor(openIdRef.current));
          return;
        }
      }
      if (target === null) {
        setLoading({ kind: "ready" });
        show(null);
        return;
      }
      setLoading({ kind: "loading" });
      try {
        const conversation = await api.getConversation(target);
        if (isCancelled()) return;
        setLoading({ kind: "ready" });
        show(conversation);
      } catch (error) {
        if (isCancelled()) return;
        if (error instanceof ApiError && error.status === 404) {
          openIdRef.current = target;
          saver.reset(null);
          apply({ type: "load", messages: [] });
          setTitle(null);
          setLoading({ kind: "missing" });
          setItems((current) => current?.filter((item) => item.id !== target) ?? current);
        } else {
          setLoading({ kind: "error", message: userMessage(error) });
        }
      }
    })();
  };

  const onRoute = useEffectEvent((target: string | null, isCancelled: () => boolean) => {
    // свой только что созданный диалог (адрес сменили мы сами) не перезагружается
    if (target !== null && target === openIdRef.current) return;
    switchTo(target, isCancelled);
  });

  useEffect(() => {
    let cancelled = false;
    onRoute(conversationId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  // сообщение из поиска: диалог загружен и показан именно тот
  const chatRef = useRef<HTMLDivElement>(null);
  const edges = useScrollEdges(chatRef);
  const shown = loading.kind === "ready" && state.messages.length > 0;
  useEffect(() => {
    if (messageAt === null || !shown || openIdRef.current !== conversationId) return;
    const message = chatRef.current?.querySelectorAll(".message")[messageAt];
    if (message !== undefined) reveal(message);
  }, [conversationId, messageAt, shown]);

  // диалог открывается с конца: там, где остановились
  const openAtEnd = useEffectEvent(() => {
    const box = chatRef.current;
    if (box !== null && messageAt === null) box.scrollTop = box.scrollHeight;
  });
  const openedKey = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (openedKey.current === composer.key) return;
    openedKey.current = composer.key;
    openAtEnd();
  }, [composer.key]);

  /** Перечитать открытый диалог (после 409 или ошибки загрузки); несохранённое теряется. */
  const reload = () => {
    const id = loading.kind === "error" ? conversationId : openIdRef.current;
    saver.reset(null);
    openIdRef.current = id;
    switchTo(id, () => false);
  };

  const rename = (value: string) => {
    const id = openIdRef.current;
    if (id === null) return;
    api.patchConversation(id, { title: value }).then(
      (meta) => {
        setTitle(meta.title);
        setItems(
          (current) =>
            current?.map((item) => (item.id === id ? { ...item, title: meta.title } : item)) ??
            current,
        );
      },
      (error: unknown) => {
        setActionError(userMessage(error));
      },
    );
  };

  const remove = () => {
    const id = openIdRef.current;
    if (id === null || !window.confirm(`Удалить диалог «${title ?? ""}»?`)) return;
    session.abort();
    api.deleteConversation(id).then(
      () => {
        drafts.remove(id);
        show(null);
        setItems((current) => current?.filter((item) => item.id !== id) ?? current);
        setReloadKey((key) => key + 1);
        window.location.hash = "chat";
      },
      (error: unknown) => {
        setActionError(userMessage(error));
      },
    );
  };

  if (models.length === 0) {
    return (
      <p className="sheet muted chat-no-models">
        Чат-моделей пока нет. Выберите и установите подходящую на вкладке{" "}
        <a href="#models">«Модели»</a>.
      </p>
    );
  }

  const ready = loading.kind === "ready";
  const status = saver.status;
  const current = models.find((m) => m.id === available(model));
  const closeSidebar = () => {
    setSidebarOpen(false);
    document.querySelector<HTMLElement>(".chat-sidebar-toggle")?.focus();
  };

  return (
    <div
      className="chat-layout"
      onKeyDown={(event) => {
        if (event.key === "Escape" && sidebarOpen) closeSidebar();
      }}
    >
      <aside className={sidebarOpen ? "chat-sidebar chat-sidebar-open" : "chat-sidebar"}>
        <div className="chat-sidebar-head">
          <span>Диалоги</span>
          <button
            type="button"
            className="button-icon"
            aria-label="Закрыть список"
            onClick={closeSidebar}
          >
            <Icon name="close" />
          </button>
        </div>
        <ConversationList
          activeId={saver.conversationId ?? (ready ? null : conversationId)}
          items={items}
          onItemsChange={setItems}
          onNew={() => {
            setSidebarOpen(false);
            window.location.hash = "chat";
          }}
          reloadKey={reloadKey}
          drafts={composer.marked}
          actions={
            <ImportButton
              settings={() => toApiSettings({ ...currentSettings(), webSearch: false })}
              create={api.createConversation}
              onDone={() => {
                setReloadKey((key) => key + 1);
              }}
            />
          }
          deps={{ listConversations: api.listConversations }}
        />
      </aside>
      {sidebarOpen && <div className="chat-shade" onClick={closeSidebar} />}

      <div className="chat">
        <ChatBar
          key={composer.key}
          title={ready ? title : null}
          saving={status.kind === "saving"}
          listOpen={sidebarOpen}
          onOpenList={() => {
            setSidebarOpen(true);
          }}
          onRename={rename}
          onSettings={() => {
            setSettingsOpen(true);
          }}
          onDelete={remove}
          model={
            <select
              id="chat-model"
              className="chat-model"
              aria-label="Модель"
              value={available(model)}
              onChange={(event) => {
                setNotice(null);
                changeSettings(event.target.value, draft);
              }}
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {modelLabel(m.id, m.cloud === true)}
                </option>
              ))}
            </select>
          }
          access={
            saver.conversationId !== null && (
              <>
                <ProjectField kind="conversation" id={saver.conversationId} />
                <AgentAccess kind="conversation" id={saver.conversationId} />
              </>
            )
          }
        />

        <div
          className={edges.moved ? "chat-scroll chat-scroll-moved" : "chat-scroll"}
          ref={chatRef}
        >
          <div className="chat-column chat-flow">
            {loading.kind === "loading" && <p className="muted">Загрузка…</p>}
            {loading.kind === "error" && <ErrorBanner message={loading.message} onRetry={reload} />}
            {loading.kind === "missing" && (
              <div className="record-missing">
                <p>Диалог не найден — возможно, его удалили</p>
                <a href="#chat">Новый чат</a>
              </div>
            )}

            {ready &&
              (state.messages.length === 0 ? (
                <div className="chat-empty">
                  <p className="chat-empty-title">О чём спросить {available(model)}?</p>
                  <p className="muted">
                    Картинку можно вставить из буфера или перетащить в поле ввода.
                  </p>
                  {title === null && (
                    <ProjectSelect
                      id="chat-project"
                      value={newProject}
                      onChange={(project) => {
                        setTarget("conversation", project);
                      }}
                    />
                  )}
                </div>
              ) : (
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
                />
              ))}
          </div>
        </div>

        <div className="chat-foot chat-column">
          {edges.away && ready && (
            <button
              type="button"
              className="button-icon chat-down"
              aria-label="Вниз"
              title="Вниз, к последнему ответу"
              onClick={() => {
                const box = chatRef.current;
                if (box !== null) box.scrollTop = box.scrollHeight;
              }}
            >
              <Icon name="down" />
            </button>
          )}
          {notice !== null && <p className="chat-notice">{notice}</p>}
          {actionError !== null && <ErrorBanner message={actionError} />}
          {status.kind === "error" && (
            <div className="chat-save-error" role="status">
              <span>Не сохранено: {status.message}</span>
              <button type="button" className="button-secondary" onClick={saver.retry}>
                Повторить сохранение
              </button>
            </div>
          )}
          {conflict && (
            <div className="chat-save-error" role="status">
              <span>Диалог изменён в другой вкладке</span>
              <button type="button" className="button-secondary" onClick={reload}>
                Загрузить заново
              </button>
            </div>
          )}

          {ready && (
            <Composer
              key={composer.key}
              disabled={conflict}
              streaming={busy}
              draft={composer.draft}
              onDraft={(value) => {
                drafts.set(openIdRef.current, value);
              }}
              onSend={(text, images) => {
                run({ type: "send", text, images });
              }}
              onStop={stop}
              option={
                config.web_search === true && (
                  <WebToggle checked={webSearch} disabled={conflict} onChange={changeWebSearch} />
                )
              }
              note={
                config.web_search === true &&
                webSearch && <WebNote cloud={current?.cloud === true} />
              }
            />
          )}
        </div>
      </div>

      {settingsOpen && (
        <Dialog
          title="Настройки ответа"
          onClose={() => {
            setSettingsOpen(false);
          }}
        >
          <ChatSettings
            value={draft}
            model={current}
            onChange={(value) => {
              changeSettings(available(model), value);
            }}
          />
        </Dialog>
      )}
    </div>
  );
}
