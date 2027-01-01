import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import type * as actionsApi from "../api/actions";
import type { ActionItem, ScannedRecord } from "../api/actions";
import type { streamChat } from "../api/chat";
import type { embed } from "../api/embeddings";
import { ApiError } from "../api/errors";
import type { Transcription, UiModel } from "../api/types";
import { ModelList } from "../chat/effort";
import { CloudNames } from "../cloud/label";
import { ActionBoard } from "./ActionBoard";
import { ActionsProvider } from "./ActionsProvider";
import { action } from "./fixtures";

const MODELS: UiModel[] = [
  { id: "gemma", kind: "chat" },
  { id: "claude", kind: "chat", cloud: true },
];
const ALL_MODELS: UiModel[] = [...MODELS, { id: "vectors", kind: "embedding" }];
const CLOUD: ReadonlySet<string> = new Set(["claude"]);
const PROJECT = { kind: "project", id: "p1" } as const;

function record(id: string, scanned = false): ScannedRecord {
  return { id, title: `Встреча ${id}`, scanned_at: scanned ? "2026-12-31T10:00:00Z" : null };
}

function result(text = "Пришлю макеты"): Transcription {
  return {
    text,
    language: "ru",
    duration: 900,
    segments: [{ id: 0, start: 0, end: 5, text }],
    words: [],
    speakers: null,
    revision: 0,
    edited: false,
    raw: "",
  };
}

/** Сервер в памяти. */
function server(items: ActionItem[] = [], records: ScannedRecord[] = [record("r1", true)]) {
  let board = { items, records };
  const change = (id: string, changes: Partial<ActionItem>) => {
    board = { ...board, items: board.items.map((i) => (i.id === id ? { ...i, ...changes } : i)) };
    return board.items.find((i) => i.id === id) ?? action({ id });
  };
  return {
    getBoard: vi.fn<typeof actionsApi.getBoard>((scope) =>
      Promise.resolve(
        scope.kind === "project"
          ? board
          : {
              items: board.items.filter((i) => i.transcription === scope.id),
              records: board.records.filter((r) => r.id === scope.id),
            },
      ),
    ),
    createAction: vi.fn<typeof actionsApi.createAction>((_scope, fields) => {
      const created = action({ ...fields, id: "new", original: "", transcription: null });
      board = { ...board, items: [...board.items, created] };
      return Promise.resolve(created);
    }),
    updateAction: vi.fn<typeof actionsApi.updateAction>((id, changes) =>
      Promise.resolve(change(id, changes)),
    ),
    setActionsStatus: vi.fn<typeof actionsApi.setActionsStatus>((ids, status) => {
      for (const id of ids) change(id, { status });
      return Promise.resolve();
    }),
    deleteAction: vi.fn<typeof actionsApi.deleteAction>((id) => {
      board = { ...board, items: board.items.filter((i) => i.id !== id) };
      return Promise.resolve();
    }),
    saveScan: vi.fn<typeof actionsApi.saveScan>((id, found) => {
      board = {
        items: [
          ...board.items,
          ...found.map((f, n) =>
            action({ ...f, id: `${id}-${String(n)}`, status: "proposed", transcription: id }),
          ),
        ],
        records: board.records.map((r) => (r.id === id ? record(id, true) : r)),
      };
      return Promise.resolve();
    }),
    embed: vi.fn<typeof embed>((_model, texts) => Promise.resolve(texts.map(() => [1]))),
    getResult: vi.fn<(id: string) => Promise<Transcription>>(() => Promise.resolve(result())),
    streamChat: vi.fn<typeof streamChat>(async function* () {
      await Promise.resolve();
      yield {
        type: "content",
        text: '[{"kind": "task", "text": "Прислать макеты", "owner": "Анна", "due": "до пятницы", "time": "00:01"}]',
      };
    }),
  };
}

type Server = ReturnType<typeof server>;

function setup(api: Server, props: Partial<Parameters<typeof ActionBoard>[0]> = {}) {
  const user = userEvent.setup();
  render(
    <CloudNames.Provider value={CLOUD}>
      <ModelList.Provider value={ALL_MODELS}>
        <ActionsProvider deps={api}>
          <ActionBoard scope={PROJECT} models={MODELS} {...props} />
        </ActionsProvider>
      </ModelList.Provider>
    </CloudNames.Provider>,
  );
  return { user, api };
}

const list = (name: string) => screen.findByRole("list", { name });

beforeEach(() => {
  localStorage.clear();
});

test("поиск по непросмотренным записям проекта и подтверждение", async () => {
  const { user, api } = setup(server([], [record("r1", true), record("r2"), record("r3")]));
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (2)" }));
  const proposed = await list("Предложено");
  await waitFor(() => {
    expect(within(proposed).getAllByRole("listitem")).toHaveLength(2);
  });
  expect(api.saveScan.mock.calls.map(([id]) => id)).toEqual(["r2", "r3"]);
  expect(api.streamChat.mock.calls[0]?.[0].model).toBe("gemma");
  // вторая встреча — та же: повтор помечен и сам не принимается
  expect(within(proposed).getByText(/Похоже на «Прислать макеты»/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Принять все (1)" }));
  expect(api.setActionsStatus).toHaveBeenLastCalledWith(["r2-0"], "open");
  const open = await list("Открытые задачи");
  expect(within(open).getByText("до пятницы")).toBeInTheDocument();
  expect(within(open).getByRole("link", { name: "Встреча r2, 00:01" })).toHaveAttribute(
    "href",
    "#history/r2?t=1",
  );
  await user.click(screen.getByRole("button", { name: "Отклонить повторы (1)" }));
  await waitFor(() => {
    expect(screen.queryByRole("list", { name: "Предложено" })).not.toBeInTheDocument();
  });
  expect(screen.queryByRole("button", { name: /Найти в новых/ })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Проверить все заново (3)" })).toBeInTheDocument();
});

test("повторный поиск не предлагает принятое и отклонённое", async () => {
  const known = action({ status: "rejected", transcription: "r1" });
  const { user, api } = setup(server([known]), { scope: { kind: "transcription", id: "r1" } });
  await user.click(await screen.findByRole("button", { name: "Проверить заново" }));
  await waitFor(() => {
    expect(api.saveScan).toHaveBeenCalledWith("r1", []);
  });
  expect(await screen.findByText("Нового не нашлось")).toBeInTheDocument();
});

test("негодный ответ по одной записи не останавливает остальные", async () => {
  const api = server([], [record("r1"), record("r2"), record("r3")]);
  api.streamChat.mockImplementationOnce(async function* () {
    await Promise.resolve();
    yield { type: "content", text: "Задач нет" };
  });
  const { user } = setup(api);
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (3)" }));
  expect(await screen.findByText(/«Встреча r1»: Модель ответила не списком/)).toBeInTheDocument();
  expect(api.saveScan.mock.calls.map(([id]) => id)).toEqual(["r2", "r3"]);
  // неудачная осталась непросмотренной
  expect(screen.getByRole("button", { name: "Найти в новых записях (1)" })).toBeEnabled();
});

test("сбой связи останавливает поиск: на остальных записях он бы повторился", async () => {
  const api = server([], [record("r1"), record("r2")]);
  api.streamChat.mockImplementationOnce(() => {
    throw new ApiError("Ollama не отвечает", 503);
  });
  const { user } = setup(api);
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (2)" }));
  expect(await screen.findByText("«Встреча r1»: Ollama не отвечает")).toBeInTheDocument();
  expect(api.streamChat).toHaveBeenCalledTimes(1);
  expect(api.saveScan).not.toHaveBeenCalled();
});

test("удалённая во время поиска запись не останавливает остальные", async () => {
  const api = server([], [record("r1"), record("r2"), record("r3")]);
  const gone = new ApiError("Распознавание 'r1' не найдено", 404, "transcription_not_found");
  api.getResult.mockRejectedValueOnce(gone);
  api.saveScan.mockRejectedValueOnce(gone);
  const { user } = setup(api);
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (3)" }));
  expect(await screen.findByText("«Встреча r1»: запись удалена")).toBeInTheDocument();
  expect(screen.getByText("«Встреча r2»: запись удалена")).toBeInTheDocument();
  expect(api.saveScan.mock.calls.map(([id]) => id)).toEqual(["r2", "r3"]);
  expect(within(await list("Предложено")).getAllByRole("listitem")).toHaveLength(1);
});

test("«Проверить заново» оставляет непринятое и добавляет новое", async () => {
  const old = action({ id: "old", status: "proposed", text: "Написать отчёт", start: 300 });
  const { user } = setup(server([old]), { scope: { kind: "transcription", id: "r1" } });
  await user.click(await screen.findByRole("button", { name: "Проверить заново" }));
  const proposed = await list("Предложено");
  expect(await within(proposed).findByText("Прислать макеты")).toBeInTheDocument();
  expect(within(proposed).getByText("Написать отчёт")).toBeInTheDocument();
});

test("известное другими словами из того же места не предлагается и помечается повтором", async () => {
  const known = action({ text: "Отправить дизайн", transcription: "r1", start: 3 });
  const { user, api } = setup(server([known], [record("r1", true), record("r2")]));
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (1)" }));
  expect(await screen.findByText(/Похоже на «Отправить дизайн»/)).toBeInTheDocument();
  expect(api.embed.mock.calls[0]?.[0]).toBe("vectors");
  expect(screen.queryByRole("button", { name: /Принять все/ })).not.toBeInTheDocument();
});

/** Закроется ли страница без вопроса. */
function closes(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return !event.defaultPrevented;
}

test("пока идёт поиск, закрытие страницы переспрашивает", async () => {
  const api = server([], [record("r1")]);
  const answer: { give?: () => void } = {};
  api.streamChat.mockImplementationOnce(async function* () {
    await new Promise<void>((resolve) => {
      answer.give = resolve;
    });
    yield { type: "content", text: "[]" };
  });
  const { user } = setup(api);
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (1)" }));
  await screen.findByRole("button", { name: "Стоп" });
  expect(closes()).toBe(false);
  answer.give?.();
  await waitFor(() => {
    expect(closes()).toBe(true);
  });
});

test("«Стоп» прерывает поиск", async () => {
  const api = server([], [record("r1"), record("r2")]);
  api.streamChat.mockImplementation(async function* (_body, signal) {
    await new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
    yield { type: "content", text: "[]" };
  });
  const { user } = setup(api);
  await user.click(await screen.findByRole("button", { name: "Найти в новых записях (2)" }));
  expect(await screen.findByText(/Встреча r1.*1 из 2/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Стоп" }));
  expect(await screen.findByRole("button", { name: "Найти в новых записях (2)" })).toBeEnabled();
  expect(api.saveScan).not.toHaveBeenCalled();
});

test("облачная модель — только по выбору и с предупреждением", async () => {
  const { user, api } = setup(server([], [record("r1")]));
  expect(await screen.findByLabelText("Модель для поиска задач")).toHaveValue("gemma");
  expect(screen.queryByText(/уйдут в интернет/)).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Модель для поиска задач"), "claude");
  expect(screen.getByText(/уйдут в интернет/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Найти в новых записях (1)" }));
  await waitFor(() => {
    expect(api.streamChat.mock.calls[0]?.[0].model).toBe("claude");
  });
});

test("задачу выполняют, правят, убирают и возвращают", async () => {
  const { user, api } = setup(
    server([
      action({ due_date: "2020-01-15" }),
      action({ id: "a2", text: "Позвонить", original: "" }),
    ]),
  );
  const open = await list("Открытые задачи");
  expect(within(open).getByText(/Просрочено: 15 января 2020/)).toBeInTheDocument();

  await user.click(within(open).getByRole("button", { name: "Изменить «Прислать макеты»" }));
  const text = screen.getByLabelText("Что сделать");
  await user.clear(text);
  await user.type(text, "Прислать макеты главной");
  await user.clear(screen.getByLabelText("Точная дата"));
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(await within(open).findByText("Прислать макеты главной")).toBeInTheDocument();
  expect(api.updateAction).toHaveBeenLastCalledWith("a1", {
    kind: "task",
    text: "Прислать макеты главной",
    owner: "Анна",
    due: "",
    due_date: null,
  });

  await user.click(within(open).getByRole("checkbox", { name: "Прислать макеты главной" }));
  await user.click(await screen.findByText("Выполнено: 1"));
  await user.click(screen.getByRole("checkbox", { name: "Прислать макеты главной" }));
  await waitFor(() => {
    expect(screen.queryByText("Выполнено: 1")).not.toBeInTheDocument();
  });

  // убранное можно вернуть; насовсем удаляется только своё — найденное модель предложила бы снова
  await user.click(screen.getByRole("button", { name: "Убрать «Прислать макеты главной»" }));
  await user.click(await screen.findByRole("button", { name: "Убрать «Позвонить»" }));
  await user.click(await screen.findByText("Убрано: 2"));
  expect(screen.queryByRole("button", { name: /Удалить «Прислать/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Вернуть «Прислать макеты главной»" }));
  await user.click(screen.getByRole("button", { name: "Удалить «Позвонить»" }));
  await waitFor(() => {
    expect(screen.queryByText(/Убрано/)).not.toBeInTheDocument();
  });
  expect(api.deleteAction.mock.calls).toEqual([["a2"]]);
  expect(within(await list("Открытые задачи")).getByText("Прислать макеты главной")).toBeVisible();
});

test("своя задача и решение", async () => {
  const { user, api } = setup(server());
  await user.click(await screen.findByRole("button", { name: "Добавить" }));
  await user.type(screen.getByLabelText("Что сделать"), "Позвонить Петру");
  await user.type(screen.getByLabelText("Ответственный"), "Анна");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(within(await list("Открытые задачи")).getByText("Позвонить Петру")).toBeInTheDocument();
  expect(api.createAction.mock.calls[0]?.[0]).toEqual(PROJECT);

  await user.click(screen.getByRole("button", { name: "Добавить" }));
  await user.selectOptions(screen.getByLabelText("Вид"), "decision");
  expect(screen.queryByLabelText("Ответственный")).not.toBeInTheDocument();
  await user.type(screen.getByLabelText("Что решили"), "Пишем на React");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(within(await list("Решения")).getByText("Пишем на React")).toBeInTheDocument();
});

test("правка предложения сразу его принимает", async () => {
  const { user, api } = setup(server([action({ status: "proposed", owner: "" })]));
  await user.click(await screen.findByRole("button", { name: "Изменить «Прислать макеты»" }));
  await user.type(screen.getByLabelText("Ответственный"), "Анна");
  await user.click(screen.getByRole("button", { name: "Сохранить и принять" }));
  expect(within(await list("Открытые задачи")).getByText("Анна")).toBeInTheDocument();
  expect(api.updateAction.mock.calls[0]?.[1]).toMatchObject({ status: "open", owner: "Анна" });
});

test("фильтр по ответственному", async () => {
  const items = [
    action({ id: "1", text: "Прислать макеты" }),
    action({ id: "2", text: "Позвонить", owner: "Пётр" }),
    action({ id: "3", text: "Написать", owner: "" }),
  ];
  const { user } = setup(server(items));
  const open = await list("Открытые задачи");
  await user.selectOptions(screen.getByLabelText("Чьи задачи"), "Пётр");
  expect(within(open).getAllByRole("listitem")).toHaveLength(1);
  await user.selectOptions(screen.getByLabelText("Чьи задачи"), "Без ответственного");
  expect(within(open).getByText("Написать")).toBeInTheDocument();
});

test("на записи таймкод перематывает плеер", async () => {
  const onSeek = vi.fn<(time: number) => void>();
  const scope = { kind: "transcription", id: "r1" } as const;
  const { user } = setup(server([action()]), { scope, onSeek });
  await user.click(await screen.findByRole("button", { name: "00:12" }));
  expect(onSeek).toHaveBeenCalledWith(12);
});

test("не сохранилось — пункт остаётся как был, причина видна", async () => {
  const api = server([action()]);
  api.updateAction.mockRejectedValueOnce(new ApiError("База данных недоступна", 503));
  const { user } = setup(api);
  const box = await screen.findByRole("checkbox", { name: "Прислать макеты" });
  await user.click(box);
  expect(await screen.findByText("База данных недоступна")).toBeInTheDocument();
  expect(box).not.toBeChecked();
});
