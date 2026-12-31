import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import type { Conversation, Transcription } from "../api/types";
import { ModelList } from "../chat/effort";
import { CloudNames } from "../cloud/label";
import { fakeApi, fakeStream } from "../documents/fixtures";
import { RecordQuestions } from "./RecordQuestions";

type Props = ComponentProps<typeof RecordQuestions>;

function transcription(text = " Сроки обсудим в пятницу."): Transcription {
  return {
    text,
    language: "russian",
    duration: 100,
    segments: [{ id: 0, start: 0, end: 100, text }],
    words: [],
    speakers: null,
    revision: 0,
    edited: false,
    raw: "{}",
  };
}

const SAVED: Conversation = {
  id: "q1",
  title: "Конспект",
  settings: {
    model: "gemma",
    system_prompt: "",
    temperature: null,
    max_tokens: null,
    reasoning_effort: null,
  },
  revision: 0,
  message_count: 2,
  created_at: "2026-12-26T10:00:00Z",
  updated_at: "2026-12-26T10:00:00Z",
  document_id: null,
  quote: null,
  context: "[00:00] Сроки",
  messages: [
    { role: "user", text: "Составь конспект", images: [] },
    {
      role: "assistant",
      text: "О сроках [01:15] и [99:00].",
      reasoning: "",
      status: "done",
      error: null,
      usage: null,
      model: "gemma",
    },
  ],
};

const CLOUD: ReadonlySet<string> = new Set(["cloud"]);

let recordId = 0;

function setup(overrides: Partial<Props> = {}, saved: Conversation[] = []) {
  // свой id у каждого теста: заметки длинных записей помнятся на уровне модуля
  recordId += 1;
  const fake = fakeApi([], saved);
  const stream = fakeStream();
  const onSeek = vi.fn<(time: number) => void>();
  const props: Props = {
    record: { id: `r${String(recordId)}`, title: "Планёрка" },
    result: transcription(),
    models: [{ id: "gemma", kind: "chat", context_length: 32_768 }],
    onSeek,
    deps: { ...fake.api, streamChat: stream.streamChat },
    ...overrides,
  };
  // StrictMode — как в приложении: вопрос не должен уйти дважды
  const view = render(
    <StrictMode>
      <CloudNames.Provider value={CLOUD}>
        <ModelList.Provider value={props.models}>
          <RecordQuestions {...props} />
        </ModelList.Provider>
      </CloudNames.Provider>
    </StrictMode>,
  );
  return { fake, stream, onSeek, props, view, user: userEvent.setup() };
}

function answer(stream: ReturnType<typeof fakeStream>, index: number, text: string) {
  stream.call(index).push({ event: { type: "content", text } });
  stream.call(index).push({ end: true });
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("конспект: один запрос с расшифровкой, сохранение с привязкой, перемотка", async () => {
  const { user, stream, fake, onSeek, props } = setup();
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  const { messages } = stream.call(0).body;
  expect(messages[0]?.content).toContain("[00:00] Сроки обсудим в пятницу.");
  expect(messages[1]).toEqual({ role: "user", content: "Составь конспект" });
  answer(stream, 0, "Сроки — в пятницу [01:15].");
  await user.click(await screen.findByRole("link", { name: "01:15" }));
  expect(onSeek).toHaveBeenCalledExactlyOnceWith(75);
  await waitFor(() => {
    expect(fake.api.replaceTail).toHaveBeenCalled();
  });
  expect(stream.calls).toHaveLength(1);
  expect(fake.api.createConversation).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      title: "Конспект",
      transcription: { id: props.record.id, context: "[00:00] Сроки обсудим в пятницу." },
    }),
  );
});

test("свой вопрос и уточнение идут с тем же контекстом", async () => {
  const { user, stream, fake } = setup();
  expect(screen.getByRole("button", { name: "Спросить" })).toBeDisabled();
  await user.type(screen.getByLabelText("Вопрос о записи"), "Когда сроки?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  answer(stream, 0, "В пятницу.");
  await screen.findByText("В пятницу.");
  expect(fake.api.createConversation.mock.calls[0]?.[0].title).toBe("Когда сроки?");
  await user.type(screen.getByLabelText("Сообщение"), "А кто?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(2);
  });
  expect(stream.call(1).body.messages.map((m) => m.role)).toEqual([
    "system",
    "user",
    "assistant",
    "user",
  ]);
  // второй вопрос берёт готовый контекст; поле после него тоже пустое
  for (const asked of ["Где?", "Кто?"]) {
    /* oxlint-disable no-await-in-loop -- вопросы задаются по очереди */
    await user.click(screen.getByRole("button", { name: "← Все вопросы" }));
    expect(screen.getByLabelText("Вопрос о записи")).toHaveValue("");
    await user.type(screen.getByLabelText("Вопрос о записи"), `${asked}{Enter}`);
    /* oxlint-enable no-await-in-loop */
  }
  await user.click(screen.getByRole("button", { name: "← Все вопросы" }));
  expect(screen.getByLabelText("Вопрос о записи")).toHaveValue("");
});

test("прежний вопрос: открыть, таймкод за концом записи — не ссылка, удалить", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { user, fake, stream } = setup({}, [SAVED]);
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  expect(await screen.findByRole("link", { name: "01:15" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "99:00" })).toBeNull();
  expect(stream.calls).toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "Удалить вопрос" }));
  await waitFor(() => {
    expect(fake.api.deleteConversation).toHaveBeenCalledWith("q1");
  });
  expect(await screen.findByLabelText("Вопрос о записи")).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.queryByRole("button", { name: /^Конспект.+/ })).toBeNull();
  });
});

test("задачи ищет свой список: кнопки нет, прежние ответы открываются", async () => {
  const { user } = setup({}, [{ ...SAVED, title: "Решения и задачи" }]);
  expect(screen.queryByRole("button", { name: "Решения и задачи" })).toBeNull();
  await user.click(await screen.findByRole("button", { name: /^Решения и задачи.+/ }));
  expect(await screen.findByText(/О сроках/)).toBeInTheDocument();
});

test("без плеера таймкоды — обычный текст", async () => {
  const { user } = setup({ onSeek: null }, [SAVED]);
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  expect(await screen.findByText(/О сроках \[01:15\]/)).toBeInTheDocument();
});

test("возврат к списку во время ответа сохраняет обрезанный ответ", async () => {
  const { user, stream, fake } = setup();
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  stream.call(0).push({ event: { type: "content", text: "Решили" } });
  await screen.findByText("Решили");
  await user.click(screen.getByRole("button", { name: "← Все вопросы" }));
  expect(stream.call(0).signal.aborted).toBe(true);
  await waitFor(() => {
    expect(fake.conversations.get("q-1")?.messages[1]).toMatchObject({
      text: "Решили",
      status: "stopped",
    });
  });
});

const LONG = {
  result: transcription(` ${"слово ".repeat(1500)}`),
  models: [{ id: "gemma", kind: "chat" as const, context_length: 4096 }],
};

test("длинная запись: ход по частям, ответ по заметкам, второй раз не читает", async () => {
  const { user, stream } = setup(LONG);
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  expect(await screen.findByText(/читаю по частям: 1 из 3/)).toBeInTheDocument();
  for (const part of [0, 1, 2]) {
    // oxlint-disable-next-line no-await-in-loop -- части идут по очереди
    await waitFor(() => {
      expect(stream.calls).toHaveLength(part + 1);
    });
    answer(stream, part, `[00:0${String(part)}] заметка ${String(part)}`);
  }
  await waitFor(() => {
    expect(stream.calls).toHaveLength(4);
  });
  expect(stream.call(3).body.messages[0]?.content).toContain("заметка 2");
  answer(stream, 3, "Готово.");
  expect(await screen.findByText(/отвечает по своим заметкам/)).toBeInTheDocument();
  await screen.findByText("Готово.");
  await user.click(screen.getByRole("button", { name: "← Все вопросы" }));
  await user.type(screen.getByLabelText("Вопрос о записи"), "Что решили?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(5);
  });
  expect(stream.call(4).body.messages[1]?.content).toBe("Что решили?");
});

test("длинная запись: «Стоп» и ошибка возвращают к вопросам", async () => {
  const { user, stream } = setup(LONG);
  await user.type(screen.getByLabelText("Вопрос о записи"), "Что решили?{Enter}");
  await user.click(await screen.findByRole("button", { name: "Стоп" }));
  expect(stream.call(0).signal.aborted).toBe(true);
  expect(screen.getByLabelText("Вопрос о записи")).toHaveValue("Что решили?");
  await user.click(screen.getByRole("button", { name: "Спросить" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(2);
  });
  stream.call(1).push({ error: new ApiError("Модели не хватило памяти", 503) });
  expect(await screen.findByRole("alert")).toHaveTextContent("Модели не хватило памяти");
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(3);
  });
});

const THREE: Props["models"] = [
  { id: "gemma", kind: "chat", context_length: 32_768 },
  { id: "tiny", kind: "chat", context_length: 8192 },
  { id: "cloud", kind: "chat", context_length: 262_144, cloud: true },
];

test("в открытом вопросе можно выбрать облачную модель: следующий ответ — её", async () => {
  const { user, stream, fake } = setup({ models: THREE }, [SAVED]);
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  const select = await screen.findByLabelText("Модель для ответа");
  expect(select).toHaveValue("gemma");
  expect(screen.queryByText(/уйдут в интернет/)).not.toBeInTheDocument();
  await user.selectOptions(select, "cloud");
  expect(screen.getByRole("option", { name: "cloud · облако" })).toBeInTheDocument();
  expect(screen.getByText(/уйдут в интернет/)).toBeInTheDocument();
  // сам выбор ничего не отправляет
  expect(stream.calls).toHaveLength(0);
  await user.type(screen.getByRole("textbox"), "А подробнее?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.model).toBe("cloud");
  expect(select).toBeDisabled();
  answer(stream, 0, "Подробнее.");
  await waitFor(() => {
    expect(fake.api.replaceTail).toHaveBeenCalled();
  });
  // выбор хранится в вопросе: после возврата к списку и открытия модель та же
  await waitFor(() => {
    expect(fake.conversations.get("q1")?.settings.model).toBe("cloud");
  });
  await user.click(screen.getByRole("button", { name: "← Все вопросы" }));
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  expect(await screen.findByLabelText("Модель для ответа")).toHaveValue("cloud");
});

test("модель, в окно которой запись не помещается, выбрать нельзя", async () => {
  const long: Conversation = { ...SAVED, context: "x".repeat(20_000) };
  const { user } = setup({ models: THREE }, [long]);
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  await screen.findByLabelText("Модель для ответа");
  expect(screen.getByRole("option", { name: /^tiny — запись не поместится/ })).toBeDisabled();
  expect(screen.getByRole("option", { name: "gemma" })).toBeEnabled();
});

test("рассуждения: выбор перед вопросом уходит в запрос", async () => {
  const { user, stream } = setup();
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "low");
  await user.click(screen.getByRole("button", { name: "Конспект" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.reasoning_effort).toBe("low");
  expect(screen.getByLabelText("Рассуждения")).toHaveValue("low");
});

test("рассуждения открытого вопроса — его собственные, смена сохраняется", async () => {
  const saved: Conversation = {
    ...SAVED,
    settings: { ...SAVED.settings, reasoning_effort: "medium" },
  };
  const { user, stream, fake } = setup({}, [saved]);
  await user.click(await screen.findByRole("button", { name: /^Конспект.+/ }));
  await screen.findByRole("button", { name: "← Все вопросы" });
  await waitFor(() => {
    expect(screen.getByLabelText("Рассуждения")).toHaveValue("medium");
  });
  await user.selectOptions(screen.getByLabelText("Рассуждения"), "none");
  await waitFor(() => {
    expect(fake.conversations.get("q1")?.settings.reasoning_effort).toBe("none");
  });
  await user.type(screen.getByRole("textbox"), "А подробнее?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.reasoning_effort).toBe("none");
});
