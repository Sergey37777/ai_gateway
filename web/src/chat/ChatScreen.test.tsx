import { render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import userEvent from "@testing-library/user-event";
import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ChatEvent } from "../api/chat";
import { ApiError } from "../api/errors";
import type { ApiChatSettings, Conversation, UiConfig, UiModel } from "../api/types";
import { ChatScreen } from "./ChatScreen";
import { ModelList } from "./effort";

const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: false,
  default_transcription: "whisper-base",
  default_diarization: null,
  models: [
    { id: "whisper-base", kind: "transcription" },
    { id: "qwen3-0.6b", kind: "chat" },
    { id: "qwen2.5vl-3b", kind: "chat" },
  ],
  languages: [],
};

type Step = { event: ChatEvent } | { end: true } | { error: unknown };

/** Управляемый streamChat: тест сам подаёт события каждого вызова. */
function fakeStream() {
  const calls: {
    body: ChatCompletionCreateParamsStreaming;
    signal: AbortSignal;
    push: (step: Step) => void;
  }[] = [];
  const streamChat = (body: ChatCompletionCreateParamsStreaming, signal: AbortSignal) => {
    const queue: Step[] = [];
    let wake: (() => void) | null = null;
    const push = (step: Step) => {
      queue.push(step);
      wake?.();
    };
    calls.push({ body, signal, push });
    signal.addEventListener("abort", () => {
      push({ error: new DOMException("Aborted", "AbortError") });
    });
    return (async function* (): AsyncGenerator<ChatEvent> {
      for (;;) {
        const step = queue.shift();
        if (step === undefined) {
          // oxlint-disable-next-line no-await-in-loop -- события подаются тестом по одному
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        if ("end" in step) return;
        if ("error" in step) throw step.error;
        yield step.event;
      }
    })();
  };
  const call = (index: number) => {
    const c = calls[index];
    if (c === undefined) throw new Error(`нет вызова ${String(index)}`);
    return c;
  };
  return { streamChat, calls, call };
}

const SETTINGS: ApiChatSettings = {
  model: "qwen3-0.6b",
  system_prompt: "",
  temperature: null,
  max_tokens: null,
  reasoning_effort: null,
};

const STAMP = "2026-11-08T10:00:00Z";

function stored(id: string, overrides: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: "Сохранённый",
    settings: SETTINGS,
    revision: 0,
    message_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
    document_id: null,
    quote: null,
    context: null,
    messages: [
      { role: "user", text: "Старый вопрос", images: [] },
      {
        role: "assistant",
        text: "Старый ответ",
        reasoning: "",
        status: "done",
        error: null,
        usage: null,
        model: "qwen3-0.6b",
      },
    ],
    ...overrides,
  };
}

function notFound(): ApiError {
  return new ApiError("Диалог не найден", 404, "conversation_not_found");
}

/** API диалогов в памяти с семантикой сервера (revision → 409, нет диалога → 404). */
function fakeConversations(initial: Conversation[] = []) {
  const store = new Map(initial.map((c) => [c.id, c]));
  let created = 0;
  const find = (id: string): Conversation => {
    const found = store.get(id);
    if (found === undefined) throw notFound();
    return found;
  };
  const api = {
    listConversations: vi.fn<Api["listConversations"]>(() =>
      Promise.resolve({
        data: [...store.values()].map((c) => ({
          id: c.id,
          title: c.title,
          model: c.settings.model,
          message_count: c.messages.length,
          created_at: c.created_at,
          updated_at: c.updated_at,
          document_id: null,
          quote: null,
        })),
        next: null,
      }),
    ),
    getConversation: vi.fn<Api["getConversation"]>((id) => Promise.resolve().then(() => find(id))),
    createConversation: vi.fn<Api["createConversation"]>((body) => {
      created += 1;
      const conversation: Conversation = {
        ...body,
        id: `new-${String(created)}`,
        revision: 0,
        message_count: body.messages.length,
        created_at: STAMP,
        updated_at: STAMP,
        document_id: body.document?.id ?? null,
        quote: body.document?.quote ?? null,
        context: body.document?.context ?? null,
      };
      store.set(conversation.id, conversation);
      return Promise.resolve(conversation);
    }),
    replaceTail: vi.fn<Api["replaceTail"]>((id, from, body) =>
      Promise.resolve().then(() => {
        const current = find(id);
        if (current.revision !== body.revision) {
          throw new ApiError("Диалог изменён", 409, "conversation_conflict");
        }
        const messages = [...current.messages.slice(0, from), ...body.messages];
        const next = { ...current, messages, revision: current.revision + 1 };
        store.set(id, next);
        return { revision: next.revision, updated_at: STAMP, message_count: messages.length };
      }),
    ),
    patchConversation: vi.fn<Api["patchConversation"]>((id, body) =>
      Promise.resolve().then(() => {
        const next = { ...find(id), ...body };
        store.set(id, next);
        return next;
      }),
    ),
    deleteConversation: vi.fn<Api["deleteConversation"]>((id) =>
      Promise.resolve().then(() => {
        find(id);
        store.delete(id);
      }),
    ),
  };
  return { api, store };
}

type Api = Required<NonNullable<ComponentProps<typeof ChatScreen>["deps"]>>;

interface SetupOptions {
  searchWeb?: Api["searchWeb"];
  conversationId?: string | null;
  conversations?: Conversation[];
  config?: UiConfig;
}

function setup(options: SetupOptions = {}) {
  const config = options.config ?? CONFIG;
  const fake = fakeStream();
  const conversations = fakeConversations(options.conversations);
  const onDirtyChange = vi.fn<(dirty: boolean) => void>();
  const user = userEvent.setup();
  const props = (conversationId: string | null, messageAt: number | null = null) => (
    <ModelList.Provider value={config.models}>
      <ChatScreen
        config={config}
        onDirtyChange={onDirtyChange}
        conversationId={conversationId}
        messageAt={messageAt}
        visible
        deps={{
          streamChat: fake.streamChat,
          ...conversations.api,
          ...(options.searchWeb !== undefined && { searchWeb: options.searchWeb }),
        }}
      />
    </ModelList.Provider>
  );
  const view = render(props(options.conversationId ?? null));
  const navigate = (conversationId: string | null, messageAt: number | null = null) => {
    view.rerender(props(conversationId, messageAt));
  };
  return { ...fake, ...conversations, user, onDirtyChange, navigate };
}

async function send(user: ReturnType<typeof userEvent.setup>, text: string) {
  await user.type(screen.getByLabelText("Сообщение"), text);
  await user.keyboard("{Enter}");
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(screen.getByRole("button", { name: "Действия с диалогом" }));
  await user.click(screen.getByRole("button", { name: item }));
}

test("отправка, стрим, markdown и перегенерация", async () => {
  const { user, call, calls, onDirtyChange } = setup();
  await send(user, "Привет");
  expect(screen.getByText("Привет", { selector: ".message-text" })).toBeInTheDocument();
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(call(0).body.model).toBe("qwen3-0.6b");
  call(0).push({ event: { type: "content", text: "Здравствуй, **мир**" } });
  expect(await screen.findByText("мир", { selector: "strong" })).toBeInTheDocument();
  call(0).push({ event: { type: "usage", usage: { prompt_tokens: 5, completion_tokens: 7 } } });
  call(0).push({ end: true });
  expect(await screen.findByRole("button", { name: "Ответить заново" })).toBeInTheDocument();
  expect(screen.getByTitle("запрос 5 · ответ 7 токенов")).toBeInTheDocument();
  // ответ сохранён — уход со страницы ничего не теряет
  await waitFor(() => {
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  await user.click(screen.getByRole("button", { name: "Ответить заново" }));
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  expect(call(1).body.messages).toEqual([{ role: "user", content: "Привет" }]);
});

test("стоп прерывает запрос и помечает ответ", async () => {
  const { user, call, calls } = setup();
  await send(user, "Долгий ответ");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ event: { type: "content", text: "Начало" } });
  await screen.findByText("Начало");
  await user.click(screen.getByRole("button", { name: "Стоп" }));
  expect(call(0).signal.aborted).toBe(true);
  expect(await screen.findByText("остановлено")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Отправить" })).toBeInTheDocument();
});

test("рассуждения — в свёрнутом блоке", async () => {
  const { user, call, calls } = setup();
  await send(user, "Подумай");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ event: { type: "reasoning", text: "размышляю о вопросе" } });
  call(0).push({ event: { type: "content", text: "Ответ" } });
  call(0).push({ end: true });
  const summary = await screen.findByText("Размышления");
  const details = summary.closest("details");
  if (details === null) throw new Error("нет <details>");
  expect(details.open).toBe(false);
  expect(within(details).getByText("размышляю о вопросе")).toBeInTheDocument();
});

test("ошибка — сообщение и «Повторить»", async () => {
  const { user, call, calls } = setup();
  await send(user, "?");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ error: new ApiError("Ollama недоступна", 503, "model_unavailable", 30) });
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Ollama недоступна. Повторите через 30 с",
  );
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
});

test("правка сообщения отправляет историю до него", async () => {
  const { user, call, calls } = setup();
  await send(user, "Первый");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ event: { type: "content", text: "Ответ 1" } });
  call(0).push({ end: true });
  await screen.findByText("Ответ 1");
  await send(user, "Второй");
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  call(1).push({ end: true });
  await waitFor(() => {
    expect(screen.getAllByRole("button", { name: "Изменить" })[0]).toBeEnabled();
  });

  const [firstEdit] = screen.getAllByRole("button", { name: "Изменить" });
  if (firstEdit === undefined) throw new Error("нет кнопки «Изменить»");
  await user.click(firstEdit);
  const editor = screen.getByLabelText("Изменить сообщение");
  await user.clear(editor);
  await user.type(editor, "Первый исправлен");
  const [resend] = screen.getAllByRole("button", { name: "Отправить" });
  if (resend === undefined) throw new Error("нет кнопки «Отправить»");
  await user.click(resend);
  await waitFor(() => {
    expect(calls).toHaveLength(3);
  });
  expect(call(2).body.messages).toEqual([{ role: "user", content: "Первый исправлен" }]);
  expect(screen.queryByText("Второй")).not.toBeInTheDocument();
});

test("сырой HTML в ответе не рендерится", async () => {
  const { user, call, calls } = setup();
  await send(user, "html");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({
    event: {
      type: "content",
      text: 'Текст <script>alert(1)</script> <img src=x onerror="alert(2)">',
    },
  });
  call(0).push({ end: true });
  await screen.findByRole("button", { name: "Ответить заново" });
  expect(document.querySelector(".chat-messages script")).toBeNull();
  expect(document.querySelector(".chat-messages img")).toBeNull();
});

test("уровень рассуждений, которого у модели нет, не отправляется, а выбранный — сохраняется", async () => {
  const claude: UiModel = {
    id: "claude",
    kind: "chat",
    cloud: true,
    efforts: ["low", "medium", "high", "xhigh", "max"],
    default_effort: "medium",
  };
  const { user, call, calls, api } = setup({
    config: { ...CONFIG, models: [...CONFIG.models, claude] },
  });
  await openMenu(user, "Настройки ответа");
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "none");
  await user.selectOptions(screen.getByLabelText("Модель"), "claude");
  await send(user, "?");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(call(0).body.model).toBe("claude");
  expect(call(0).body).not.toHaveProperty("reasoning_effort");
  call(0).push({ event: { type: "content", text: "ок" } });
  call(0).push({ end: true });
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "max");
  await user.click(await screen.findByRole("button", { name: "Ответить заново" }));
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  expect(call(1).body.reasoning_effort).toBe("max");
  await waitFor(() => {
    expect(api.patchConversation.mock.calls.at(-1)?.[1].settings?.reasoning_effort).toBe("max");
  });
});

test("настройки уходят в запрос", async () => {
  const { user, call, calls } = setup();
  await user.selectOptions(screen.getByLabelText("Модель"), "qwen2.5vl-3b");
  await openMenu(user, "Настройки ответа");
  await user.type(screen.getByLabelText("Системный промпт"), "Кратко");
  await user.type(screen.getByLabelText("Температура"), "0.2");
  await user.type(screen.getByLabelText("Макс. токенов"), "100");
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "none");
  await send(user, "?");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(call(0).body).toMatchObject({
    model: "qwen2.5vl-3b",
    temperature: 0.2,
    max_tokens: 100,
    reasoning_effort: "none",
    messages: [
      { role: "system", content: "Кратко" },
      { role: "user", content: "?" },
    ],
  });
});

beforeEach(() => {
  window.location.hash = "#chat";
  try {
    window.localStorage.clear();
  } catch {
    // хранилище может быть недоступно — тесты от него не зависят
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("первая отправка создаёт диалог, ответ дописывается, адрес — #chat/<id>", async () => {
  const { user, call, calls, api, onDirtyChange } = setup();
  await send(user, "Привет\nвторая строка");
  await waitFor(() => {
    expect(api.createConversation).toHaveBeenCalledOnce();
  });
  expect(api.createConversation.mock.calls[0]?.[0]).toMatchObject({
    title: "Привет",
    settings: SETTINGS,
    messages: [{ role: "user", text: "Привет\nвторая строка", images: [] }],
  });
  await waitFor(() => {
    expect(window.location.hash).toBe("#chat/new-1");
  });
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  call(0).push({ event: { type: "content", text: "Здравствуйте" } });
  call(0).push({ end: true });
  await waitFor(() => {
    expect(api.replaceTail).toHaveBeenCalledOnce();
  });
  expect(api.replaceTail.mock.calls[0]).toEqual([
    "new-1",
    1,
    {
      revision: 0,
      messages: [
        expect.objectContaining({ text: "Здравствуйте", status: "done", model: "qwen3-0.6b" }),
      ],
    },
  ]);
  await waitFor(() => {
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  expect(api.getConversation).not.toHaveBeenCalled();
  expect(await screen.findByRole("heading", { name: "Привет" })).toBeInTheDocument();
  expect(await screen.findByRole("link", { name: /Привет/ })).toBeInTheDocument();
});

test("открытие сохранённого диалога восстанавливает сообщения и настройки", async () => {
  const conversation = stored("c1", { settings: { ...SETTINGS, system_prompt: "Кратко" } });
  const { user } = setup({ conversationId: "c1", conversations: [conversation] });
  expect(screen.getByText("Загрузка…")).toBeInTheDocument();
  expect(await screen.findByText("Старый ответ")).toBeInTheDocument();
  expect(screen.getByText("Старый вопрос")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Сохранённый" })).toBeInTheDocument();
  await openMenu(user, "Настройки ответа");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Системный промпт").value).toBe("Кратко");
});

test("модели из диалога нет — выбрана первая доступная с пометкой", async () => {
  setup({
    conversationId: "c1",
    conversations: [stored("c1", { settings: { ...SETTINGS, model: "gone-model" } })],
  });
  expect(
    await screen.findByText("Модель gone-model недоступна, выбрана qwen3-0.6b"),
  ).toBeInTheDocument();
  expect(screen.getByLabelText<HTMLSelectElement>("Модель").value).toBe("qwen3-0.6b");
});

test("продолжение диалога с картинкой отправляет её в LLM", async () => {
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  const conversation = stored("c1", {
    messages: [
      { role: "user", text: "Что это?", images: [{ name: "cat.png", data_url: dataUrl }] },
      ...stored("c1").messages.slice(1),
    ],
  });
  const { user, calls, call } = setup({ conversationId: "c1", conversations: [conversation] });
  await screen.findByText("Старый ответ");
  await send(user, "А ещё?");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  expect(call(0).body.messages[0]).toEqual({
    role: "user",
    content: [
      { type: "text", text: "Что это?" },
      { type: "image_url", image_url: { url: dataUrl } },
    ],
  });
});

test("«Стоп» сразу: пустой остановленный ответ сохраняется и не уходит в LLM", async () => {
  const { user, calls, call, api } = setup({ conversationId: "c1", conversations: [stored("c1")] });
  await screen.findByText("Старый ответ");
  await send(user, "Вопрос");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  await user.click(screen.getByRole("button", { name: "Стоп" }));
  await waitFor(() => {
    expect(api.replaceTail).toHaveBeenCalledTimes(2);
  });
  expect(api.replaceTail.mock.calls[1]?.[2].messages).toEqual([
    expect.objectContaining({ role: "assistant", text: "", status: "stopped" }),
  ]);
  await send(user, "Ещё");
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  expect(call(1).body.messages).toEqual([
    { role: "user", content: "Старый вопрос" },
    { role: "assistant", content: "Старый ответ" },
    { role: "user", content: "Вопрос" },
    { role: "user", content: "Ещё" },
  ]);
});

test("409 — плашка, отправка заблокирована, «Загрузить заново» перечитывает", async () => {
  const { user, calls, call, api, store } = setup({
    conversationId: "c1",
    conversations: [stored("c1")],
  });
  await screen.findByText("Старый ответ");
  // другая вкладка успела записать
  const other = stored("c1", { revision: 5 });
  store.set("c1", other);
  await send(user, "Вопрос");
  expect(await screen.findByText("Диалог изменён в другой вкладке")).toBeInTheDocument();
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ end: true });
  expect(screen.getByLabelText("Сообщение")).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Загрузить заново" }));
  await waitFor(() => {
    expect(api.getConversation).toHaveBeenCalledTimes(2);
  });
  await waitFor(() => {
    expect(screen.queryByText("Диалог изменён в другой вкладке")).not.toBeInTheDocument();
  });
  expect(screen.queryByText("Вопрос")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Сообщение")).toBeEnabled();
});

test("сбой записи — «Не сохранено» и «Повторить»", async () => {
  const { user, api } = setup({ conversationId: "c1", conversations: [stored("c1")] });
  await screen.findByText("Старый ответ");
  api.replaceTail.mockRejectedValueOnce(
    new ApiError("База данных недоступна", 503, "database_unavailable"),
  );
  await send(user, "Вопрос");
  expect(await screen.findByText(/Не сохранено: База данных недоступна/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Повторить сохранение" }));
  await waitFor(() => {
    expect(screen.queryByText(/Не сохранено/)).not.toBeInTheDocument();
  });
  expect(api.replaceTail).toHaveBeenCalledTimes(2);
});

test("переключение диалога во время стрима сохраняет обрезанный ответ", async () => {
  const { user, calls, call, api, navigate } = setup({
    conversationId: "c1",
    conversations: [stored("c1"), stored("c2", { title: "Второй", messages: [] })],
  });
  await screen.findByText("Старый ответ");
  await send(user, "Вопрос");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ event: { type: "content", text: "Начало" } });
  await screen.findByText("Начало");
  navigate("c2");
  await waitFor(() => {
    expect(call(0).signal.aborted).toBe(true);
  });
  expect(await screen.findByRole("heading", { name: "Второй" })).toBeInTheDocument();
  const saved = api.replaceTail.mock.calls.flatMap((c) => c[2].messages);
  expect(saved).toContainEqual(
    expect.objectContaining({ role: "assistant", text: "Начало", status: "stopped" }),
  );
});

test("диалога нет — «Диалог не найден» и ссылка на новый чат", async () => {
  setup({ conversationId: "missing" });
  expect(await screen.findByText(/Диалог не найден/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Новый чат" }).getAttribute("href")).toBe("#chat");
});

test("переименование и удаление", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { user, api } = setup({ conversationId: "c1", conversations: [stored("c1")] });
  await screen.findByText("Старый ответ");
  await openMenu(user, "Переименовать");
  const input = screen.getByRole("textbox", { name: "Название" });
  await user.clear(input);
  await user.type(input, "Новое название{Enter}");
  await waitFor(() => {
    expect(api.patchConversation).toHaveBeenCalledWith("c1", { title: "Новое название" });
  });
  expect(await screen.findByRole("heading", { name: "Новое название" })).toBeInTheDocument();
  await openMenu(user, "Удалить диалог");
  await waitFor(() => {
    expect(api.deleteConversation).toHaveBeenCalledWith("c1");
  });
  await waitFor(() => {
    expect(window.location.hash).toBe("#chat");
  });
  expect(screen.queryByText("Старый ответ")).not.toBeInTheDocument();
});

function claudeExport(): File {
  const data = [
    {
      uuid: "claude-1",
      name: "Старый диалог из Claude",
      created_at: "2024-03-01T10:00:00Z",
      updated_at: "2024-03-02T10:00:00Z",
      chat_messages: [
        { sender: "human", text: "Привет из прошлого" },
        { sender: "assistant", text: "Здравствуйте" },
      ],
    },
  ];
  return new File([JSON.stringify(data)], "conversations.json", { type: "application/json" });
}

test("импорт экспорта Claude: подтверждение, создание, итог и список", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const { user, api } = setup();
  await user.upload(screen.getByLabelText("Файл экспорта"), claudeExport());
  expect(await screen.findByText("Импортирован 1 диалог")).toBeInTheDocument();
  expect(confirm).toHaveBeenCalledWith("В файле 1 диалог из Claude. Импортировать?");
  expect(api.createConversation).toHaveBeenCalledWith({
    title: "Старый диалог из Claude",
    settings: {
      model: "qwen3-0.6b",
      system_prompt: "",
      temperature: null,
      max_tokens: null,
      reasoning_effort: null,
    },
    messages: [
      { role: "user", text: "Привет из прошлого", images: [] },
      {
        role: "assistant",
        text: "Здравствуйте",
        reasoning: "",
        status: "done",
        error: null,
        usage: null,
        model: null,
      },
    ],
    imported: {
      source: "claude",
      id: "claude-1",
      created_at: "2024-03-01T10:00:00.000Z",
      updated_at: "2024-03-02T10:00:00.000Z",
    },
  });
  // список перечитан с сервера — импортированный диалог в нём
  expect(await screen.findByRole("link", { name: /Старый диалог из Claude/ })).toBeInTheDocument();
});

test("импорт: отказ в подтверждении ничего не создаёт; чужой файл — ошибка", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const { user, api } = setup();
  await user.upload(screen.getByLabelText("Файл экспорта"), claudeExport());
  await waitFor(() => {
    expect(window.confirm).toHaveBeenCalled();
  });
  expect(screen.getByRole("button", { name: "Импорт…" })).toBeEnabled();
  expect(api.createConversation).not.toHaveBeenCalled();
  await user.upload(
    screen.getByLabelText("Файл экспорта"),
    new File(['{"a": 1}'], "other.json", { type: "application/json" }),
  );
  expect(
    await screen.findByText("other.json: Не похоже на экспорт ChatGPT или Claude"),
  ).toBeInTheDocument();
});

test("переход из поиска показывает найденное сообщение", async () => {
  const scroll = vi.fn<(this: Element) => void>();
  Element.prototype.scrollIntoView = scroll;
  const { navigate } = setup({ conversations: [stored("c1")] });
  navigate("c1", 1);
  const answer = (await screen.findByText("Старый ответ")).closest(".message");
  await waitFor(() => {
    expect(answer).toHaveClass("reveal");
  });
  expect(scroll.mock.contexts).toEqual([answer]);
  // то же место ещё раз, теперь из уже открытого диалога
  navigate("c1", null);
  navigate("c1", 1);
  expect(scroll.mock.contexts).toEqual([answer, answer]);
});

const WEB_CONFIG: UiConfig = {
  ...CONFIG,
  web_search: true,
  models: [
    { id: "qwen3-0.6b", kind: "chat", context_length: 32_768 },
    { id: "cloudy", kind: "chat", cloud: true },
  ],
};
const PAGE = {
  url: "https://site.example/news",
  title: "PostgreSQL 19 вышел",
  site: "site.example",
  date: "2026-11-19",
  text: "Полный текст новости. ".repeat(60),
  full: true,
};
const toggle = () => screen.getByRole("checkbox", { name: "Искать в интернете" });

test("поиск в интернете выключен или не настроен — запрос идёт сразу", async () => {
  const searchWeb = vi.fn<Api["searchWeb"]>();
  const { user, call } = setup({ config: WEB_CONFIG, searchWeb });
  expect(toggle()).not.toBeChecked();
  await send(user, "Привет");
  expect(call(0).body.messages).toEqual([{ role: "user", content: "Привет" }]);
  expect(searchWeb).not.toHaveBeenCalled();
});

test("поиск не настроен на сервере — переключателя нет", () => {
  setup();
  expect(screen.queryByRole("checkbox", { name: "Искать в интернете" })).toBeNull();
});

test("поиск в интернете: запрос, страницы, ответ со ссылками, источники сохраняются", async () => {
  const waiting: ((answer: Awaited<ReturnType<Api["searchWeb"]>>) => void)[] = [];
  const searchWeb = vi.fn<Api["searchWeb"]>(
    () =>
      new Promise((resolve) => {
        waiting.push(resolve);
      }),
  );
  const { user, call, calls, store, api } = setup({ config: WEB_CONFIG, searchWeb });
  await user.click(toggle());
  expect(screen.getByText(/Запрос уйдёт в поисковые системы/)).toBeVisible();
  await send(user, "Что нового в PostgreSQL?");
  expect(screen.getByText("Составляет запрос…")).toBeVisible();
  call(0).push({ event: { type: "content", text: "postgresql 19 новости" } });
  call(0).push({ end: true });
  expect(await screen.findByText("Ищет: «postgresql 19 новости»…")).toBeVisible();
  expect(searchWeb.mock.calls[0]?.[0]).toEqual(["postgresql 19 новости"]);
  waiting[0]?.({
    pages: [PAGE, { ...PAGE, url: "https://b.example/", title: "Вторая", full: false }],
    found: 52,
  });
  await waitFor(() => {
    expect(calls).toHaveLength(2);
  });
  expect(JSON.stringify(call(1).body.messages)).toContain("Полный текст новости. Полный");
  call(1).push({ event: { type: "content", text: "Вышла версия 19 [1]." } });
  call(1).push({ end: true });
  const link = await screen.findByRole("link", { name: "[1]" });
  expect(link).toHaveAttribute("href", PAGE.url);
  expect(link).toHaveAttribute("target", "_blank");
  const sources = screen.getByRole("region", { name: "Источники" });
  expect(sources).toHaveTextContent(
    "Искали: «postgresql 19 новости» · найдено страниц: 52, прочитано: 1",
  );
  expect(within(sources).getByRole("link", { name: PAGE.title })).toHaveAttribute("href", PAGE.url);
  expect(sources).toHaveTextContent("19 ноября 2026");
  expect(sources).toHaveTextContent("только описание");
  await waitFor(() => {
    expect(store.get("new-1")?.messages).toHaveLength(2);
  });
  const saved = store.get("new-1")?.messages[1];
  expect(saved?.role === "assistant" && saved.web?.queries).toEqual(["postgresql 19 новости"]);
  expect(saved?.role === "assistant" && saved.web?.sources[0]?.text.length).toBe(500);
  expect(saved?.role === "assistant" && saved.web?.found).toBe(52);
  expect(api.createConversation.mock.calls[0]?.[0].settings.web_search).toBe(true);
});

test("ошибка поиска — ответа нет, «Повторить» ищет заново", async () => {
  const searchWeb = vi
    .fn<Api["searchWeb"]>()
    .mockRejectedValueOnce(new ApiError("В интернете ничего не нашлось.", 404))
    .mockResolvedValueOnce({ pages: [PAGE], found: 1 });
  const { user, call, calls } = setup({ config: WEB_CONFIG, searchWeb });
  await user.click(toggle());
  await send(user, "Вопрос");
  call(0).push({ end: true });
  expect(await screen.findByRole("alert")).toHaveTextContent("ничего не нашлось");
  expect(calls).toHaveLength(1);
  // модель не составила запрос — искали сам вопрос
  expect(searchWeb.mock.calls[0]?.[0]).toEqual(["Вопрос"]);
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  call(1).push({ event: { type: "content", text: "другой запрос" } });
  call(1).push({ end: true });
  await waitFor(() => {
    expect(calls).toHaveLength(3);
  });
  expect(searchWeb.mock.calls[1]?.[0]).toEqual(["другой запрос"]);
});

test("«Стоп» во время поиска: запоздавшие страницы ничего не меняют", async () => {
  const waiting: ((answer: Awaited<ReturnType<Api["searchWeb"]>>) => void)[] = [];
  let signal: AbortSignal | undefined;
  const searchWeb: Api["searchWeb"] = (_queries, given) => {
    signal = given;
    return new Promise((resolve) => {
      waiting.push(resolve);
    });
  };
  const { user, call, calls } = setup({ config: WEB_CONFIG, searchWeb });
  await user.click(toggle());
  await send(user, "Вопрос");
  call(0).push({ end: true });
  await screen.findByText(/^Ищет:/);
  await user.click(screen.getByRole("button", { name: "Стоп" }));
  expect(signal?.aborted).toBe(true);
  waiting[0]?.({ pages: [PAGE], found: 1 });
  expect(await screen.findByText("остановлено")).toBeVisible();
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  expect(calls).toHaveLength(1);
  expect(screen.queryByText(/^Ищет:/)).toBeNull();
  expect(screen.queryByRole("region", { name: "Источники" })).toBeNull();
});

test("облачная модель — предупреждение, что найденное уйдёт провайдеру", async () => {
  const { user } = setup({ config: WEB_CONFIG });
  await user.click(toggle());
  expect(screen.queryByText(/провайдеру модели/)).toBeNull();
  await user.selectOptions(screen.getByLabelText("Модель"), "cloudy");
  expect(screen.getByText(/провайдеру модели/)).toBeVisible();
});

test("переключатель помнит сохранённый диалог, а в новом — выключен", async () => {
  const web = { queries: ["старый запрос"], sources: [{ ...PAGE, text: "Начало" }] };
  const conversation = stored("c-1", { settings: { ...SETTINGS, web_search: true } });
  const [question, reply] = conversation.messages;
  if (question === undefined || reply?.role !== "assistant") throw new Error("нет сообщений");
  const messages = [question, { ...reply, text: "Ответ [1]", web }];
  const { navigate } = setup({
    config: WEB_CONFIG,
    conversationId: "c-1",
    conversations: [{ ...conversation, messages }],
  });
  expect(await screen.findByRole("link", { name: "[1]" })).toHaveAttribute("href", PAGE.url);
  expect(screen.getByText(/старый запрос/)).toBeVisible();
  expect(toggle()).toBeChecked();
  navigate(null);
  await screen.findByText(/О чём спросить/);
  expect(toggle()).not.toBeChecked();
});

test("внешняя картинка в ответе не загружается — вместо неё ссылка", async () => {
  const { user, call } = setup();
  await send(user, "Вопрос");
  const text = "![схема](https://evil.example/x.png?d=тайна) и ![](https://b.example/y.png)";
  call(0).push({ event: { type: "content", text } });
  call(0).push({ end: true });
  const link = await screen.findByRole("link", { name: /схема/ });
  expect(link.getAttribute("href")).toContain("https://evil.example/x.png");
  expect(screen.getByRole("link", { name: /b\.example/ })).toBeVisible();
  expect(document.querySelector(".markdown img")).toBeNull();
});

test("ответ по интернету копируется вместе с адресами", async () => {
  const web = { queries: ["q"], sources: [{ ...PAGE, text: "Начало" }] };
  const conversation = stored("c-1");
  const [question, reply] = conversation.messages;
  if (question === undefined || reply?.role !== "assistant") throw new Error("нет сообщений");
  const messages = [question, { ...reply, text: "Ответ [1]", web }];
  const { user } = setup({
    config: WEB_CONFIG,
    conversationId: "c-1",
    conversations: [{ ...conversation, messages }],
  });
  vi.stubGlobal("isSecureContext", true);
  await user.click(await screen.findByRole("button", { name: "Копировать" }));
  await screen.findByRole("button", { name: "Скопировано" });
  expect(await navigator.clipboard.readText()).toBe(
    `Ответ [1]\n\nИсточники:\n[1] ${PAGE.title} — ${PAGE.url}`,
  );
});

test("в ответе по интернету нажимаются только ссылки на источники", async () => {
  const web = { queries: ["q"], sources: [{ ...PAGE, text: "Начало" }] };
  const conversation = stored("c-1");
  const [question, reply] = conversation.messages;
  if (question === undefined || reply?.role !== "assistant") throw new Error("нет сообщений");
  const text =
    "Факт [1]. https://evil.example/?q=код [Подробнее](https://evil.example/b) " +
    "![x](https://evil.example/c.png) [сам источник](https://site.example/news)";
  setup({
    config: WEB_CONFIG,
    conversationId: "c-1",
    conversations: [{ ...conversation, messages: [question, { ...reply, text, web }] }],
  });
  const answer = (await screen.findByRole("link", { name: "[1]" })).closest(".markdown");
  const links = [...(answer?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"));
  expect(links).toEqual([PAGE.url, PAGE.url]);
  // адрес виден: понятно, что это и куда вело
  expect(answer).toHaveTextContent("https://evil.example/?q=код");
  expect(answer).toHaveTextContent("Подробнее (https://evil.example/b)");
});

test("правка в середине: прежнее продолжение сохранено и возвращается стрелкой", async () => {
  const conversation = stored("c1");
  const { user, call, calls, api } = setup({ conversationId: "c1", conversations: [conversation] });
  await screen.findByText("Старый ответ");
  await user.click(screen.getByRole("button", { name: "Изменить" }));
  const editor = screen.getByLabelText("Изменить сообщение");
  await user.clear(editor);
  await user.type(editor, "Новый вопрос");
  const [resend] = screen.getAllByRole("button", { name: "Отправить" });
  if (resend === undefined) throw new Error("нет кнопки «Отправить»");
  await user.click(resend);
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  // в базе прежнее продолжение есть ещё до нового ответа
  await waitFor(() => {
    expect(api.replaceTail).toHaveBeenCalledOnce();
  });
  expect(api.replaceTail.mock.calls[0]?.[2].messages[0]?.variants).toEqual({
    index: 1,
    others: [conversation.messages],
  });
  call(0).push({ event: { type: "content", text: "Новый ответ" } });
  call(0).push({ end: true });
  await screen.findByRole("button", { name: "Ответить заново" });
  await user.click(screen.getByRole("button", { name: "Предыдущий вариант" }));
  expect(screen.getByText("Старый ответ")).toBeInTheDocument();
  expect(screen.queryByText("Новый ответ")).toBeNull();
  await waitFor(() => {
    expect(api.replaceTail.mock.lastCall?.[2].messages[0]?.variants?.index).toBe(0);
  });
});

test("черновик остаётся в своём диалоге и отмечен в списке", async () => {
  const { user, navigate } = setup({
    conversationId: "c1",
    conversations: [stored("c1"), stored("c2", { title: "Другой" })],
  });
  await screen.findByText("Старый ответ");
  await user.type(screen.getByLabelText("Сообщение"), "недописано");
  navigate("c2");
  await screen.findByRole("heading", { name: "Другой" });
  expect(screen.getByLabelText("Сообщение")).toHaveValue("");
  expect(screen.getByText("Черновик").closest("a")).toHaveAttribute("href", "#chat/c1");
  navigate("c1");
  await screen.findByRole("heading", { name: "Сохранённый" });
  expect(screen.getByLabelText("Сообщение")).toHaveValue("недописано");
  expect(screen.queryByText("Черновик")).toBeNull();
});

test("текст, набранный до создания диалога, не теряется и переходит к нему", async () => {
  const { user, call, calls } = setup();
  await send(user, "Первый");
  await user.type(screen.getByLabelText("Сообщение"), "второй");
  await waitFor(() => {
    expect(calls).toHaveLength(1);
  });
  call(0).push({ event: { type: "content", text: "Ответ" } });
  call(0).push({ end: true });
  await waitFor(() => {
    expect(window.location.hash).toMatch(/^#chat\/.+/);
  });
  await user.type(screen.getByLabelText("Сообщение"), "!");
  expect(screen.getByLabelText("Сообщение")).toHaveValue("второй!");
  const saved = window.localStorage.getItem("aigw.chat.drafts") ?? "";
  expect(saved).toContain("второй!");
  expect(saved).toContain(window.location.hash.slice("#chat/".length));
});

const openList = () => document.querySelector(".chat-sidebar-open");

test("список диалогов на узком экране закрывается крестиком, Esc и нажатием мимо", async () => {
  const { user } = setup();
  const opener = screen.getByRole("button", { name: "Диалоги" });
  await user.click(opener);
  expect(openList()).not.toBeNull();
  await user.keyboard("{Escape}");
  expect(openList()).toBeNull();
  await user.click(opener);
  await user.click(screen.getByRole("button", { name: "Закрыть список" }));
  expect(openList()).toBeNull();
  await user.click(opener);
  const shade = document.querySelector(".chat-shade");
  if (shade === null) throw new Error("нет подложки");
  await user.click(shade);
  expect(openList()).toBeNull();
});
