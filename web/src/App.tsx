import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getApiKey, onUnauthorized, setApiKey } from "./api/apiKey";
import { fetchConfig } from "./api/config";
import { userMessage } from "./api/errors";
import type { TranscriptionJob, UiConfig } from "./api/types";
import { ApiKeyDialog } from "./components/ApiKeyDialog";
import { ErrorBanner } from "./components/ErrorBanner";
import { ChatScreen } from "./chat/ChatScreen";
import { ModelList } from "./chat/effort";
import { HistoryScreen } from "./history/HistoryScreen";
import { RecordScreen } from "./history/RecordScreen";
import { CloudNames, GatewayNames } from "./cloud/label";
import {
  conversationHash,
  documentHash,
  knowledgeHash,
  parseRoute,
  proposalHash,
  recordHash,
  searchHash,
  type Tab,
} from "./route";
import { ActionsProvider } from "./actions/ActionsProvider";
import { useKnowledgeList } from "./knowledge/useKnowledgeList";
import { ProjectsProvider } from "./projects/ProjectsProvider";
import { SearchScreen } from "./search/SearchScreen";
import { TranscribeScreen } from "./transcribe/TranscribeScreen";

// документы — отдельный чанк: CodeMirror, KaTeX и плагины Markdown грузятся при первом открытии
const DocumentsScreen = lazy(() =>
  import("./documents/DocumentsScreen").then((module) => ({ default: module.DocumentsScreen })),
);

// каталог моделей открывают редко — тоже отдельный чанк
const ModelsScreen = lazy(() =>
  import("./models/ModelsScreen").then((module) => ({ default: module.ModelsScreen })),
);

const GatewaysSection = lazy(() =>
  import("./gateways/GatewaysSection").then((module) => ({ default: module.GatewaysSection })),
);
const CloudSection = lazy(() =>
  import("./cloud/CloudSection").then((module) => ({ default: module.CloudSection })),
);

const ProjectsScreen = lazy(() =>
  import("./projects/ProjectsScreen").then((module) => ({ default: module.ProjectsScreen })),
);

const KnowledgeScreen = lazy(() =>
  import("./knowledge/KnowledgeScreen").then((module) => ({ default: module.KnowledgeScreen })),
);

const ConnectScreen = lazy(() =>
  import("./connect/ConnectScreen").then((module) => ({ default: module.ConnectScreen })),
);

const TABS: { id: Tab; label: string }[] = [
  { id: "transcribe", label: "Распознавание" },
  { id: "history", label: "История" },
  { id: "projects", label: "Проекты" },
  { id: "search", label: "Поиск" },
  { id: "knowledge", label: "База знаний" },
  { id: "chat", label: "Чат" },
  { id: "documents", label: "Документы" },
  { id: "models", label: "Модели" },
  { id: "connect", label: "Подключение" },
];

type ConfigState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; config: UiConfig };

export function App() {
  const [configState, setConfigState] = useState<ConfigState>({ status: "loading" });
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  const { tab } = route;
  // только что загруженные файлы: запись истории играет их (с видеорядом), а не Opus
  const [recentFiles, setRecentFiles] = useState<ReadonlyMap<string, File>>(() => new Map());
  // null — диалог скрыт; строка — показан с этим сообщением ("" — без сообщения)
  const [keyPrompt, setKeyPrompt] = useState<string | null>(null);
  const [dirty, setDirty] = useState({
    transcribe: false,
    chat: false,
    documents: false,
    knowledge: false,
  });
  // диалог чата живёт, пока открыты другие вкладки: их адрес (#history…) его не закрывает
  const [chatId, setChatId] = useState(route.conversationId);
  if (tab === "chat" && route.conversationId !== chatId) setChatId(route.conversationId);
  // открытый документ (и вопрос) тоже переживает переход на другие вкладки
  const [docRoute, setDocRoute] = useState({ id: route.documentId, question: route.questionId });
  if (
    tab === "documents" &&
    (route.documentId !== docRoute.id || route.questionId !== docRoute.question)
  ) {
    setDocRoute({ id: route.documentId, question: route.questionId });
  }
  // документы монтируются при первом открытии вкладки и дальше живут (как чат)
  const [documentsMounted, setDocumentsMounted] = useState(tab === "documents");
  if (tab === "documents" && !documentsMounted) setDocumentsMounted(true);
  // поиск тоже: «назад» из найденной записи возвращает к находкам
  const [answerId, setAnswerId] = useState(route.searchId);
  if (tab === "search" && route.searchId !== answerId) setAnswerId(route.searchId);
  const [searchMounted, setSearchMounted] = useState(tab === "search");
  if (tab === "search" && !searchMounted) setSearchMounted(true);

  // база знаний живёт дальше, как документы: несохранённая правка не теряется
  const [knowledgeAt, setKnowledgeAt] = useState({
    page: route.knowledgeId,
    proposal: route.proposalId,
  });
  if (
    tab === "knowledge" &&
    (route.knowledgeId !== knowledgeAt.page || route.proposalId !== knowledgeAt.proposal)
  ) {
    setKnowledgeAt({ page: route.knowledgeId, proposal: route.proposalId });
  }
  const [knowledgeMounted, setKnowledgeMounted] = useState(tab === "knowledge");
  if (tab === "knowledge" && !knowledgeMounted) setKnowledgeMounted(true);

  const load = useCallback(() => {
    fetchConfig().then(
      (config) => {
        setConfigState({ status: "ready", config });
        if (config.auth_required && getApiKey() === null) setKeyPrompt("");
      },
      (error: unknown) => {
        setConfigState({ status: "error", message: userMessage(error) });
      },
    );
  }, []);

  // набор чат-моделей мог измениться (в том числе в другом окне): обновить списки, не трогая
  // открытые экраны при сбое и когда ничего не поменялось
  const refresh = useCallback(() => {
    fetchConfig().then(
      (config) => {
        setConfigState((current) =>
          current.status === "ready" && JSON.stringify(current.config) === JSON.stringify(config)
            ? current
            : { status: "ready", config },
        );
      },
      () => {
        // прежняя конфигурация остаётся; модель появится после перезагрузки страницы
      },
    );
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);

  const ready = configState.status === "ready";
  const knowledge = useKnowledgeList(ready);
  const waiting = knowledge.list?.proposals.length ?? 0;
  useEffect(() => {
    if (!ready) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("hashchange", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("hashchange", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, refresh]);

  useEffect(
    () =>
      onUnauthorized(() => {
        setKeyPrompt("Ключ не подошёл");
      }),
    [],
  );

  const cloudNames = useMemo(
    () =>
      new Set(
        configState.status === "ready"
          ? configState.config.models.filter((m) => m.cloud === true).map((m) => m.id)
          : [],
      ),
    [configState],
  );

  const gatewayNames = useMemo(
    () =>
      new Map(
        configState.status === "ready"
          ? configState.config.models.flatMap((m) =>
              m.provider === undefined ? [] : [[m.id, m.provider] as const],
            )
          : [],
      ),
    [configState],
  );

  const anyDirty = dirty.transcribe || dirty.chat || dirty.documents || dirty.knowledge;
  useEffect(() => {
    if (!anyDirty) return undefined;
    // идёт загрузка файла или есть несохранённый диалог: перезагрузка их потеряет
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [anyDirty]);

  const onTranscribeDirty = useCallback((value: boolean) => {
    setDirty((d) => (d.transcribe === value ? d : { ...d, transcribe: value }));
  }, []);
  const onChatDirty = useCallback((value: boolean) => {
    setDirty((d) => (d.chat === value ? d : { ...d, chat: value }));
  }, []);

  const onDocumentsDirty = useCallback((value: boolean) => {
    setDirty((d) => (d.documents === value ? d : { ...d, documents: value }));
  }, []);

  const onKnowledgeDirty = useCallback((value: boolean) => {
    setDirty((d) => (d.knowledge === value ? d : { ...d, knowledge: value }));
  }, []);

  // на узком экране вкладки прокручиваются: выбранная — в видимой части
  const tabsRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const tabs = tabsRef.current;
    const selected = tabs?.querySelector<HTMLElement>(`#tab-${tab}`);
    if (!ready || tabs === null || selected === null || selected === undefined) return;
    const middle = selected.offsetLeft - tabs.offsetLeft + selected.offsetWidth / 2;
    tabs.scrollLeft = middle - tabs.clientWidth / 2;
  }, [tab, ready]);

  const selectTab = (id: Tab) => {
    const conversationId = id === "chat" ? chatId : null;
    const documentId = id === "documents" ? docRoute.id : null;
    const questionId = id === "documents" ? docRoute.question : null;
    const searchId = id === "search" ? answerId : null;
    const knowledgeId = id === "knowledge" ? knowledgeAt.page : null;
    const proposalId = id === "knowledge" ? knowledgeAt.proposal : null;
    setRoute({
      tab: id,
      recordId: null,
      conversationId,
      documentId,
      questionId,
      searchId,
      projectId: null,
      knowledgeId,
      proposalId,
      at: null,
    });
    if (conversationId !== null) window.location.hash = conversationHash(conversationId);
    else if (documentId !== null) window.location.hash = documentHash(documentId, questionId);
    else if (searchId !== null) window.location.hash = searchHash(searchId);
    else if (knowledgeId !== null) window.location.hash = knowledgeHash(knowledgeId);
    else if (proposalId !== null) window.location.hash = proposalHash(proposalId);
    else window.location.hash = id;
  };

  const onCreated = useCallback((job: TranscriptionJob, file: File) => {
    setRecentFiles((files) => new Map(files).set(job.id, file));
    window.location.hash = recordHash(job.id);
  }, []);

  return (
    <div className={tab === "chat" && ready ? "app app-chat" : "app"}>
      <header className="app-header">
        <h1 className="brand">
          <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
            <path d="M8 20v-8M12 23V9M16 20v-8M20 25V7M24 20v-8" />
          </svg>
          <span className="brand-name">ai_gateway</span>
        </h1>
        {configState.status === "ready" && (
          <nav role="tablist" className="tabs" ref={tabsRef}>
            {TABS.map(({ id, label }) => (
              <button
                key={id}
                type="button"
                role="tab"
                id={`tab-${id}`}
                aria-selected={tab === id}
                aria-controls={`panel-${id}`}
                onClick={() => {
                  selectTab(id);
                }}
              >
                {id === "knowledge" && waiting > 0 ? `${label} (${String(waiting)})` : label}
              </button>
            ))}
          </nav>
        )}
        {configState.status === "ready" && configState.config.auth_required && (
          <button
            type="button"
            className="button-secondary header-key"
            onClick={() => {
              setKeyPrompt("");
            }}
          >
            Ключ API
          </button>
        )}
      </header>

      <main
        className={
          tab === "documents" || tab === "knowledge" || route.projectId !== null
            ? "app-main app-main-wide"
            : "app-main"
        }
      >
        {configState.status === "loading" && <p className="muted">Загрузка…</p>}
        {configState.status === "error" && (
          <ErrorBanner
            message={configState.message}
            onRetry={() => {
              setConfigState({ status: "loading" });
              load();
            }}
          />
        )}
        {configState.status === "ready" && (
          <CloudNames.Provider value={cloudNames}>
            <GatewayNames.Provider value={gatewayNames}>
              <ModelList.Provider value={configState.config.models}>
                <ProjectsProvider>
                  <ActionsProvider>
                    {/* обе вкладки смонтированы всегда: переключение не теряет состояние */}
                    <section
                      role="tabpanel"
                      id="panel-transcribe"
                      aria-labelledby="tab-transcribe"
                      hidden={tab !== "transcribe"}
                    >
                      <TranscribeScreen
                        config={configState.config}
                        onDirtyChange={onTranscribeDirty}
                        onCreated={onCreated}
                      />
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-history"
                      aria-labelledby="tab-history"
                      hidden={tab !== "history"}
                    >
                      {/* история монтируется только открытой: скрытая не опрашивает сервер */}
                      {tab === "history" &&
                        (route.recordId === null ? (
                          <HistoryScreen />
                        ) : (
                          <RecordScreen
                            key={`${route.recordId}?${String(route.at)}`}
                            id={route.recordId}
                            startAt={route.at}
                            localFile={recentFiles.get(route.recordId) ?? null}
                            diarization={configState.config.default_diarization !== null}
                            chatModels={configState.config.models.filter((m) => m.kind === "chat")}
                            onDeleted={() => {
                              window.location.hash = "history";
                            }}
                          />
                        ))}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-projects"
                      aria-labelledby="tab-projects"
                      hidden={tab !== "projects"}
                    >
                      {tab === "projects" && (
                        <Suspense fallback={<p className="muted">Загрузка…</p>}>
                          <ProjectsScreen config={configState.config} projectId={route.projectId} />
                        </Suspense>
                      )}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-search"
                      aria-labelledby="tab-search"
                      hidden={tab !== "search"}
                    >
                      {searchMounted && (
                        <SearchScreen
                          visible={tab === "search"}
                          answerId={answerId}
                          models={configState.config.models.filter((m) => m.kind === "chat")}
                        />
                      )}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-knowledge"
                      aria-labelledby="tab-knowledge"
                      hidden={tab !== "knowledge"}
                    >
                      {knowledgeMounted && (
                        <Suspense fallback={<p className="muted">Загрузка…</p>}>
                          <KnowledgeScreen
                            list={knowledge.list}
                            error={knowledge.error}
                            refresh={knowledge.refresh}
                            pageId={knowledgeAt.page}
                            proposalId={knowledgeAt.proposal}
                            authRequired={configState.config.auth_required}
                            visible={tab === "knowledge"}
                            onDirtyChange={onKnowledgeDirty}
                          />
                        </Suspense>
                      )}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-chat"
                      aria-labelledby="tab-chat"
                      hidden={tab !== "chat"}
                    >
                      <ChatScreen
                        config={configState.config}
                        onDirtyChange={onChatDirty}
                        conversationId={chatId}
                        messageAt={tab === "chat" ? route.at : null}
                        visible={tab === "chat"}
                      />
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-documents"
                      aria-labelledby="tab-documents"
                      hidden={tab !== "documents"}
                    >
                      {documentsMounted && (
                        <Suspense fallback={<p className="muted">Загрузка…</p>}>
                          <DocumentsScreen
                            config={configState.config}
                            onDirtyChange={onDocumentsDirty}
                            documentId={docRoute.id}
                            questionId={docRoute.question}
                            at={tab === "documents" ? route.at : null}
                            visible={tab === "documents"}
                          />
                        </Suspense>
                      )}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-models"
                      aria-labelledby="tab-models"
                      hidden={tab !== "models"}
                    >
                      {/* как история: скрытый экран не опрашивает сервер, установка идёт и без него */}
                      {tab === "models" && (
                        <Suspense fallback={<p className="muted">Загрузка…</p>}>
                          <ModelsScreen
                            config={configState.config}
                            onModelsChange={refresh}
                            cloud={
                              <>
                                <CloudSection
                                  config={configState.config}
                                  onModelsChange={refresh}
                                />
                                <GatewaysSection
                                  config={configState.config}
                                  onModelsChange={refresh}
                                />
                              </>
                            }
                          />
                        </Suspense>
                      )}
                    </section>
                    <section
                      role="tabpanel"
                      id="panel-connect"
                      aria-labelledby="tab-connect"
                      hidden={tab !== "connect"}
                    >
                      {tab === "connect" && (
                        <Suspense fallback={<p className="muted">Загрузка…</p>}>
                          <ConnectScreen config={configState.config} />
                        </Suspense>
                      )}
                    </section>
                  </ActionsProvider>
                </ProjectsProvider>
              </ModelList.Provider>
            </GatewayNames.Provider>
          </CloudNames.Provider>
        )}
      </main>

      {keyPrompt !== null && (
        <ApiKeyDialog
          message={keyPrompt === "" ? null : keyPrompt}
          onSave={(key) => {
            setApiKey(key);
            setKeyPrompt(null);
          }}
          {...(getApiKey() !== null && {
            onCancel: () => {
              setKeyPrompt(null);
            },
          })}
        />
      )}
    </div>
  );
}
