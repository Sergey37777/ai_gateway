import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { strToU8, zipSync } from "fflate";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { parseRoute } from "../route";
import { DocumentsScreen } from "./DocumentsScreen";
import { CONFIG, doc, fakeApi, fakeStream, question } from "./fixtures";
import type { SourceEditor } from "./SourceEditor";

// CodeMirror в jsdom не набирает текст: исходник подменяется полем ввода
vi.mock("./SourceEditor", () => ({
  SourceEditor: (props: Parameters<typeof SourceEditor>[0]) => (
    <textarea
      aria-label="Исходник документа"
      value={props.value}
      readOnly={props.readOnly}
      onChange={(event) => {
        props.onChange(event.target.value);
      }}
    />
  ),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn<(config: unknown) => void>(),
    render: vi.fn<(id: string, code: string) => Promise<{ svg: string }>>(() =>
      Promise.resolve({ svg: "<svg></svg>" }),
    ),
  },
}));

function Harness({ deps }: { deps: NonNullable<Parameters<typeof DocumentsScreen>[0]["deps"]> }) {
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
  return (
    <DocumentsScreen
      config={CONFIG}
      onDirtyChange={vi.fn<(dirty: boolean) => void>()}
      documentId={route.documentId}
      questionId={route.questionId}
      at={route.at}
      visible
      deps={deps}
    />
  );
}

function setup(
  hash: string,
  documents = [doc("d1")],
  questions = [question("q1", "d1", "FOR UPDATE")],
) {
  window.location.hash = hash;
  const fake = fakeApi(documents, questions);
  const stream = fakeStream();
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  render(<Harness deps={{ ...fake.api, streamChat: stream.streamChat }} />);
  return { fake, stream, user };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.location.hash = "";
});

test("открытие документа: превью, оглавление, список слева", async () => {
  setup("#documents/d1");
  const preview = await screen.findByTestId("doc-preview");
  expect(await within(preview).findByRole("heading", { name: "Хранилище" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { level: 2, name: "Спека" })).toBeInTheDocument();
  const outline = screen.getByRole("navigation", { name: "Оглавление" });
  expect(within(outline).getByRole("button", { name: "Хранилище" })).toBeInTheDocument();
  expect(await screen.findByRole("link", { name: /Спека/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("нет документа → «Документ не найден»", async () => {
  setup("#documents/нет");
  expect(await screen.findByText(/Документ не найден/)).toBeInTheDocument();
});

test("«Новый документ» создаёт пустой и открывает его рядом с исходником", async () => {
  const { fake, user } = setup("#documents", [], []);
  await user.click(await screen.findByRole("button", { name: "Новый документ" }));
  expect(fake.api.createDocument).toHaveBeenCalledWith({
    title: "Без названия",
    filename: "Без названия.md",
    format: "markdown",
    text: "",
  });
  await waitFor(() => {
    expect(window.location.hash).toBe("#documents/doc-1");
  });
  expect(await screen.findByLabelText("Исходник документа")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Рядом" })).toBeChecked();
});

test("загрузка: удачный файл создаётся и открывается, ошибка — в списке", async () => {
  const { fake, user } = setup("#documents", [], []);
  const good = new File(["# Привет\n\nмир"], "good.md");
  const bad = new File([new Uint8Array([0xcf, 0xf0, 0xe8])], "bad.md");
  await user.upload(await screen.findByLabelText("Загрузить файлы"), [good, bad]);
  await waitFor(() => {
    expect(fake.api.createDocument).toHaveBeenCalledOnce();
  });
  expect(fake.api.createDocument.mock.calls[0]?.[0]).toMatchObject({
    title: "good",
    text: "# Привет\n\nмир",
  });
  expect(await screen.findByText("bad.md: Файл не в UTF-8")).toBeInTheDocument();
  await waitFor(() => {
    expect(window.location.hash).toBe("#documents/doc-1");
  });
});

test("загрузка архива: документ на каждый текстовый файл, итог и ход загрузки", async () => {
  const { fake, user } = setup("#documents", [], []);
  const archive = new File(
    [
      zipSync({
        "notes/a.md": strToU8("# A"),
        "notes/sub/b.txt": strToU8("b"),
        "notes/pic.png": new Uint8Array([1]),
      }),
    ],
    "notes.zip",
  );
  await user.upload(await screen.findByLabelText("Загрузить файлы"), archive);
  await waitFor(() => {
    expect(fake.api.createDocument).toHaveBeenCalledTimes(2);
  });
  expect(fake.api.createDocument.mock.calls.map(([body]) => body.title)).toEqual(["a", "sub/b"]);
  expect(
    await screen.findByText("Из архива notes.zip: 2 документа, пропущено 1 файл других типов"),
  ).toBeInTheDocument();
  await waitFor(() => {
    expect(window.location.hash).toBe("#documents/doc-2");
  });
});

test("правка → автосохранение через 1,5 с; конфликт → плашка и «Скачать мою версию»", async () => {
  const { fake, user } = setup("#documents/d1");
  await user.click(await screen.findByRole("radio", { name: "Исходник" }));
  const editor = screen.getByLabelText("Исходник документа");
  await user.type(editor, "!");
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  await waitFor(() => {
    expect(fake.api.writeText).toHaveBeenCalledOnce();
  });
  expect(await screen.findByText("Сохранено")).toBeInTheDocument();
  // документ изменили в другой вкладке
  const current = fake.documents.get("d1");
  if (current === undefined) throw new Error("нет документа");
  fake.documents.set("d1", { ...current, revision: 9 });
  await user.type(editor, "?");
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  expect(await screen.findByText("Документ изменён в другой вкладке")).toBeInTheDocument();
  expect(screen.getByLabelText("Исходник документа")).toHaveAttribute("readonly");
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:x");
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn<() => void>() }),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  await user.click(screen.getByRole("button", { name: "Скачать мою версию" }));
  expect(click).toHaveBeenCalled();
  const blob = createObjectURL.mock.calls[0]?.[0];
  expect(await blob?.text()).toContain("транзакции.\n!?");
});

test("переименование и удаление с вопросами", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { fake, user } = setup("#documents/d1");
  const menu = async () => {
    await user.click(await screen.findByRole("button", { name: "Действия с документом" }));
  };
  await menu();
  await user.click(screen.getByRole("button", { name: "Переименовать" }));
  const input = screen.getByRole("textbox", { name: "Название" });
  await user.clear(input);
  await user.type(input, "Итоги{Enter}");
  expect(fake.api.renameDocument).toHaveBeenCalledWith("d1", "Итоги");
  expect(await screen.findByRole("heading", { level: 2, name: "Итоги" })).toBeInTheDocument();
  await menu();
  expect(screen.getByRole("button", { name: "Скачать" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить" }));
  expect(window.confirm).toHaveBeenCalledWith(
    "Удалить документ «Итоги» и 1 вопрос? Цитаты из него в сохранённых ответах поиска останутся.",
  );
  await waitFor(() => {
    expect(fake.api.deleteDocument).toHaveBeenCalledWith("d1");
  });
  await waitFor(() => {
    expect(window.location.hash).toBe("#documents");
  });
});

test("выделение в превью → «Спросить» → черновик с цитатой и контекстом", async () => {
  const { fake, user } = setup("#documents/d1", [doc("d1")], []);
  const preview = await screen.findByTestId("doc-preview");
  const paragraph = await within(preview).findByText("replace_tail в одной транзакции.");
  const text = paragraph.firstChild;
  if (text === null) throw new Error("нет текста");
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, "replace_tail".length);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  // клик сбросил бы выделение: отпускание кнопки мыши после выделения
  fireEvent.mouseUp(paragraph);
  await user.click(await screen.findByRole("button", { name: "Спросить модель" }));
  const form = await screen.findByRole("form", { name: "Новый вопрос" });
  expect(within(form).getByText("«replace_tail»")).toBeInTheDocument();
  await user.click(within(form).getByRole("button", { name: "Спросить" }));
  await waitFor(() => {
    expect(fake.api.createConversation).toHaveBeenCalledOnce();
  });
  const body = fake.api.createConversation.mock.calls[0]?.[0];
  expect(body?.document?.quote).toBe("replace_tail");
  expect(body?.document?.context).toContain("Раздел: Спека › Хранилище");
  await waitFor(() => {
    expect(window.location.hash).toBe("#documents/d1/q-1");
  });
});

test("после отправки закрытие и открытие панели показывает список, а не старый черновик", async () => {
  const { fake, stream, user } = setup("#documents/d1", [doc("d1")], []);
  const preview = await screen.findByTestId("doc-preview");
  const paragraph = await within(preview).findByText("replace_tail в одной транзакции.");
  const text = paragraph.firstChild;
  if (text === null) throw new Error("нет текста");
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, "replace_tail".length);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent.mouseUp(paragraph);
  await user.click(await screen.findByRole("button", { name: "Спросить модель" }));
  const form = await screen.findByRole("form", { name: "Новый вопрос" });
  await user.click(within(form).getByRole("button", { name: "Спросить" }));
  await waitFor(() => {
    expect(fake.api.createConversation).toHaveBeenCalledOnce();
  });
  stream.call(0).push({ end: true });
  await user.click(screen.getByRole("button", { name: "Закрыть вопросы" }));
  await user.click(screen.getByRole("button", { name: /Вопросы/ }));
  expect(await screen.findByRole("button", { name: /«replace_tail»/ })).toBeInTheDocument();
  expect(screen.queryByRole("form", { name: "Новый вопрос" })).toBeNull();
});

test("правка модели: «Применить» меняет документ и сохраняет его, «Отменить» возвращает", async () => {
  const q = question("q1", "d1", "replace_tail");
  const assistant = q.messages[1];
  if (assistant?.role !== "assistant") throw new Error("нет ответа");
  const answer = [
    "Уточнил формулировку:",
    "<<<<<<< SEARCH",
    "replace_tail в одной транзакции.",
    "=======",
    "replace_tail выполняется в одной транзакции.",
    ">>>>>>> REPLACE",
  ].join("\n");
  q.messages = [q.messages[0] ?? assistant, { ...assistant, text: answer }];
  const { fake, user } = setup("#documents/d1/q1", [doc("d1")], [q]);
  const card = await screen.findByRole("group", { name: "Правка документа" });
  await user.click(within(card).getByRole("button", { name: "Применить" }));
  const preview = screen.getByTestId("doc-preview");
  expect(
    await within(preview).findByText("replace_tail выполняется в одной транзакции."),
  ).toBeInTheDocument();
  expect(within(card).getByText("Правка применена")).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(1500);
  });
  await waitFor(() => {
    expect(fake.api.writeText).toHaveBeenCalledOnce();
  });
  expect(fake.api.writeText.mock.calls[0]?.[1].text).toBe(
    "# Спека\n\n## Хранилище\n\nreplace_tail выполняется в одной транзакции.\n",
  );
  await user.click(within(card).getByRole("button", { name: "Отменить" }));
  expect(await within(preview).findByText("replace_tail в одной транзакции.")).toBeInTheDocument();
  expect(within(card).getByRole("button", { name: "Применить" })).toBeInTheDocument();
});

test("переход из поиска: раздел показан один раз, правка туда не возвращает", async () => {
  const scroll = vi.fn<(this: Element) => void>();
  Element.prototype.scrollIntoView = scroll;
  setup("#documents/d1?at=9");
  const preview = await screen.findByTestId("doc-preview");
  const heading = await within(preview).findByRole("heading", { name: "Хранилище" });
  await waitFor(() => {
    expect(heading).toHaveClass("reveal");
  });
  expect(scroll.mock.contexts).toEqual([heading]);
  act(() => {
    window.location.hash = "#documents/d1";
  });
  await vi.advanceTimersByTimeAsync(50);
  act(() => {
    window.location.hash = "#documents/d1?at=22";
  });
  await waitFor(() => {
    expect(scroll).toHaveBeenCalledTimes(2);
  });
  expect(scroll.mock.contexts[1]).toHaveTextContent("replace_tail в одной транзакции.");
});

test("переход из поиска в простой текст выделяет строку", async () => {
  const text = "первая\nвторая строка\nтретья";
  setup("#documents/d1?at=7", [doc("d1", { format: "text", filename: "a.txt", text })]);
  await screen.findByTestId("doc-preview");
  await waitFor(() => {
    expect(window.getSelection()?.toString()).toBe("вторая строка");
  });
});

test("узкий экран: оглавление — в меню, список документов — под значком", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const { user } = setup("#documents/d1");
  await screen.findByTestId("doc-preview");
  expect(screen.queryByRole("navigation", { name: "Оглавление" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Действия с документом" }));
  await user.click(screen.getByRole("button", { name: "Оглавление" }));
  expect(screen.getByRole("navigation", { name: "Оглавление" })).toBeInTheDocument();
  const toggle = screen.getByRole("button", { name: "Список документов" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  await user.click(screen.getByRole("button", { name: "Закрыть список" }));
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  vi.unstubAllGlobals();
});
