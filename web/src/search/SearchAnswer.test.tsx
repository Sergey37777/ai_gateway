import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { getSearchStatus, searchArchive } from "../api/search";
import type { Conversation, SearchHit, UiModel } from "../api/types";
import { ModelList } from "../chat/effort";
import { readStoredSettings, storeSettings } from "../chat/storedSettings";
import { CloudNames } from "../cloud/label";
import { fakeApi, fakeStream, question } from "../documents/fixtures";
import { parseRoute } from "../route";
import { DOCUMENT_HIT, hit, status } from "./fixtures";
import { SearchScreen } from "./SearchScreen";

const MODELS: UiModel[] = [
  { id: "gemma4-12b", kind: "chat", context_length: 32_768 },
  { id: "cloud", kind: "chat", context_length: 262_144, cloud: true },
];
const CLOUD: ReadonlySet<string> = new Set(["cloud"]);

const SAVED: Conversation = {
  ...question("a1", "", ""),
  title: "Когда запуск",
  document_id: null,
  quote: null,
  context: "[1] …",
  sources: [
    { ...hit(), deleted: false },
    { ...DOCUMENT_HIT, deleted: true },
  ],
  messages: [
    { role: "user", text: "Когда запуск", images: [] },
    {
      role: "assistant",
      text: "В марте [1], перенесли [2].",
      reasoning: "",
      status: "done",
      error: null,
      usage: null,
      model: "gemma4-12b",
    },
  ],
};

type Deps = NonNullable<Parameters<typeof SearchScreen>[0]["deps"]>;

function Harness({ models, deps }: { models: UiModel[]; deps: Deps }) {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(window.location.hash));
    };
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
    };
  }, []);
  return <SearchScreen visible answerId={route.searchId} models={models} deps={deps} />;
}

function setup(
  options: { hash?: string; models?: UiModel[]; found?: SearchHit[]; saved?: Conversation[] } = {},
) {
  window.location.hash = options.hash ?? "#search";
  const fake = fakeApi([], options.saved ?? []);
  const stream = fakeStream();
  const found = options.found ?? [hit(), DOCUMENT_HIT];
  const deps = {
    ...fake.api,
    streamChat: stream.streamChat,
    searchArchive: vi.fn<typeof searchArchive>(() =>
      Promise.resolve({ mode: "hybrid", data: found }),
    ),
    getSearchStatus: vi.fn<typeof getSearchStatus>(() => Promise.resolve(status())),
  };
  render(
    <StrictMode>
      <CloudNames.Provider value={CLOUD}>
        <ModelList.Provider value={options.models ?? MODELS}>
          <Harness models={options.models ?? MODELS} deps={deps} />
        </ModelList.Provider>
      </CloudNames.Provider>
    </StrictMode>,
  );
  return { fake, stream, deps, user: userEvent.setup() };
}

const field = () => screen.getByRole("searchbox", { name: "Что найти" });

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.location.hash = "";
});

test("вопрос модели: один запрос с фрагментами, ссылки, сохранение с источниками", async () => {
  const { user, stream, fake } = setup();
  await user.type(field(), "Когда запуск");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  const { messages, model } = stream.call(0).body;
  expect(model).toBe("gemma4-12b");
  expect(messages[0]?.content).toContain("[1] Запись «Планёрка»");
  expect(messages[1]).toEqual({ role: "user", content: "Когда запуск" });
  stream.call(0).push({ event: { type: "content", text: "В марте [1]." } });
  stream.call(0).push({ end: true });

  const cited = await screen.findByRole("link", { name: "[1]" });
  expect(cited).toHaveAttribute("href", "#history/r1?t=754.2");
  await waitFor(() => {
    expect(window.location.hash).toBe("#search/q-1");
  });
  expect(stream.calls).toHaveLength(1);
  const saved = fake.api.createConversation.mock.calls[0]?.[0];
  expect(saved?.title).toBe("Когда запуск");
  expect(saved?.search?.sources).toEqual([hit(), DOCUMENT_HIT]);
  expect(saved?.search?.context).toContain("[2] Документ «План релиза»");

  const sources = screen.getByRole("region", { name: "Источники" });
  expect(
    within(sources)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href")),
  ).toEqual(["#history/r1?t=754.2", "#documents/d1?at=120"]);
  // ссылка из ответа открывает место здесь же, а не в новой вкладке
  await user.click(cited);
  expect(window.location.hash).toBe("#history/r1?t=754.2");
});

test("ничего не нашлось — модель не спрашивается", async () => {
  const { user, stream } = setup({ found: [] });
  await user.type(field(), "рецепт борща");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  expect(await screen.findByText(/Ничего не нашлось/)).toBeVisible();
  expect(stream.calls).toHaveLength(0);
});

test("прежний ответ: удалённый источник подписан и не ссылка, уточнение — с тем же контекстом", async () => {
  const { user, stream } = setup({ saved: [SAVED] });
  await user.click(await screen.findByRole("link", { name: /Когда запуск/ }));
  expect(window.location.hash).toBe("#search/a1");
  expect(await screen.findByRole("link", { name: "[1]" })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "[2]" })).toBeNull();
  const sources = screen.getByRole("region", { name: "Источники" });
  const [first, second] = within(sources).getAllByRole("listitem");
  expect(first).not.toHaveTextContent("источник удалён");
  expect(second).toHaveTextContent("источник удалён");
  expect(second).toHaveTextContent("Запуск перенесён");
  expect(within(sources).getAllByRole("link")).toHaveLength(1);
  expect(stream.calls).toHaveLength(0);

  await user.type(screen.getByLabelText("Сообщение"), "А кто?{Enter}");
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.messages[0]?.content).toContain("[1] …");
  await user.click(screen.getByRole("button", { name: "← К поиску" }));
  expect(window.location.hash).toBe("#search");
  expect(field()).toBeVisible();
});

test("ответ по адресу открывается и удаляется", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { user, fake } = setup({ hash: "#search/a1", saved: [SAVED] });
  expect(await screen.findByText(/перенесли/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить вопрос" }));
  await waitFor(() => {
    expect(fake.conversations.size).toBe(0);
  });
  expect(await screen.findByRole("searchbox", { name: "Что найти" })).toBeInTheDocument();
  expect(window.location.hash).toBe("#search");
  await waitFor(() => {
    expect(screen.queryByRole("link", { name: /Когда запуск/ })).toBeNull();
  });
});

test("облачная модель сама не выбирается, а выбранная предупреждает", async () => {
  const { user, stream } = setup({ models: MODELS.toReversed() });
  const select = screen.getByLabelText("Модель для ответа");
  expect(select).toHaveValue("gemma4-12b");
  expect(screen.queryByText(/уйдут в интернет/)).toBeNull();
  await user.selectOptions(select, "cloud");
  expect(screen.getByText(/найденные фрагменты и вопрос уйдут в интернет/)).toBeVisible();
  await user.type(field(), "Когда запуск");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body.model).toBe("cloud");
});

test("нет чат-моделей — только поиск", async () => {
  setup({ models: [], saved: [SAVED] });
  expect(await screen.findByRole("link", { name: /Когда запуск/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Спросить модель" })).toBeNull();
});

test("ушли к поиску раньше, чем вопрос сохранился: ответ не открывается сам", async () => {
  const { user, stream, fake } = setup();
  const pending: (() => void)[] = [];
  const create = fake.api.createConversation.getMockImplementation();
  fake.api.createConversation.mockImplementation(
    (body) =>
      new Promise((resolve, reject) => {
        pending.push(() => {
          create?.(body).then(resolve, reject);
        });
      }),
  );
  await user.type(field(), "Когда запуск");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  await user.click(screen.getByRole("button", { name: "← К поиску" }));
  expect(stream.call(0).signal.aborted).toBe(true);
  pending[0]?.();
  // вопрос сохранён и появился в списке, но экран — тот, что выбрал пользователь
  await user.click(await screen.findByRole("button", { name: "Прежние вопросы" }));
  expect(await screen.findByRole("link", { name: /Когда запуск/ })).toBeInTheDocument();
  expect(window.location.hash).toBe("#search");
  expect(field()).toBeVisible();
});

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...SAVED,
    id: `a${String(i + 1)}`,
    title: `Вопрос ${String(i + 1)}`,
  }));
const savedLinks = () => screen.queryAllByRole("link", { name: /^Вопрос \d/ });

test("прежние вопросы: до поиска видны пять, остальные — по кнопке", async () => {
  const { user } = setup({ saved: many(7) });
  await waitFor(() => {
    expect(savedLinks()).toHaveLength(5);
  });
  await user.click(screen.getByRole("button", { name: "Показать ещё" }));
  expect(savedLinks()).toHaveLength(7);
  expect(screen.queryByRole("button", { name: "Показать ещё" })).toBeNull();
});

test("прежние вопросы: при находках — одна строка над ними, раскрывается", async () => {
  const { user } = setup({ saved: many(2) });
  await waitFor(() => {
    expect(savedLinks()).toHaveLength(2);
  });
  await user.type(field(), "Когда запуск{Enter}");
  const found = await screen.findByRole("link", { name: /Планёрка/ });
  expect(savedLinks()).toHaveLength(0);
  const toggle = screen.getByRole("button", { name: "Прежние вопросы" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  // листать до низа не нужно: строка стоит до первой находки
  expect(toggle.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(savedLinks()).toHaveLength(2);
  await user.click(toggle);
  expect(savedLinks()).toHaveLength(0);
});

const CLAUDE: UiModel = {
  id: "claude",
  kind: "chat",
  context_length: 200_000,
  cloud: true,
  efforts: ["low", "medium", "high", "xhigh", "max"],
  default_effort: "medium",
};

const effort = () => screen.getByLabelText("Рассуждения");

test("рассуждения: сначала — как в чате, свой выбор уходит в запрос и чат не меняет", async () => {
  storeSettings({
    model: "gemma4-12b",
    system_prompt: "",
    temperature: null,
    max_tokens: null,
    reasoning_effort: "high",
  });
  const { user, stream, fake } = setup({ models: [...MODELS, CLAUDE] });
  await user.click(screen.getByText(/^Ответ модели/));
  expect(effort()).toHaveValue("high");
  await user.selectOptions(screen.getByLabelText("Модель для ответа"), "claude");
  expect(within(effort()).getByRole("option", { name: "по умолчанию (medium)" })).toBeVisible();
  await user.selectOptions(effort(), "max");
  await user.type(field(), "Когда запуск");
  await user.click(screen.getByRole("button", { name: "Спросить модель" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(1);
  });
  expect(stream.call(0).body).toMatchObject({ model: "claude", reasoning_effort: "max" });
  // в открытом ответе — тот же уровень; пока модель отвечает, его не сменить
  expect(effort()).toHaveValue("max");
  expect(effort()).toBeDisabled();
  stream.call(0).push({ event: { type: "content", text: "В марте [1]." } });
  stream.call(0).push({ end: true });
  await waitFor(() => {
    expect(effort()).toBeEnabled();
  });
  // «по умолчанию» тоже выбор: к уровню из чата не возвращаемся
  await user.selectOptions(effort(), "");
  await user.click(await screen.findByRole("button", { name: "Ответить заново" }));
  await waitFor(() => {
    expect(stream.calls).toHaveLength(2);
  });
  expect(stream.call(1).body).not.toHaveProperty("reasoning_effort");
  await waitFor(() => {
    expect([...fake.conversations.values()][0]?.settings.reasoning_effort).toBeNull();
  });
  expect(readStoredSettings()?.draft.reasoningEffort).toBe("high");
});

test("у модели без уровней выбора рассуждений нет", () => {
  setup({ models: [{ ...CLAUDE, efforts: [], cloud: false }] });
  expect(screen.queryByLabelText("Рассуждения")).toBeNull();
});
