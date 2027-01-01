import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import type { listConversations } from "../api/conversations";
import type { getSearchStatus, searchArchive } from "../api/search";
import type { SearchResult } from "../api/types";
import { DIALOG_HIT, DOCUMENT_HIT, hit, status } from "./fixtures";
import { SearchScreen } from "./SearchScreen";

const FOUND: SearchResult = { mode: "hybrid", data: [hit(), DOCUMENT_HIT, DIALOG_HIT] };

function setup(overrides: { search?: typeof searchArchive; status?: typeof getSearchStatus } = {}) {
  const deps = {
    searchArchive: vi.fn<typeof searchArchive>(overrides.search ?? (() => Promise.resolve(FOUND))),
    getSearchStatus: vi.fn<typeof getSearchStatus>(
      overrides.status ?? (() => Promise.resolve(status())),
    ),
    listConversations: vi.fn<typeof listConversations>(() =>
      Promise.resolve({ data: [], next: null }),
    ),
  };
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  const view = render(<SearchScreen visible deps={deps} />);
  return { deps, user, view };
}

const field = () => screen.getByRole("searchbox", { name: "Что найти" });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

test("находки: ссылки на место, время, спикеры и раздел", async () => {
  const { deps, user } = setup();
  await user.type(field(), "  когда запуск {Enter}");
  const items = await screen.findAllByRole("listitem");
  const links = items.map((item) => within(item).getByRole("link").getAttribute("href"));
  expect(links).toEqual(["#history/r1?t=754.2", "#documents/d1?at=120", "#chat/c1?m=1"]);
  const [record, document] = items;
  expect(deps.searchArchive.mock.calls[0]?.[0]).toEqual({ query: "когда запуск" });

  expect(record).toHaveTextContent("Планёрка");
  expect(record).toHaveTextContent("12:34–13:21");
  expect(record).toHaveTextContent("Анна, Пётр");
  expect(record).toHaveTextContent("выкатываемся в конце марта");

  expect(document).toHaveTextContent("План › Сроки");
  // раздел уже назван: решётки заголовка в цитате не нужны
  expect(document).toHaveTextContent("Сроки Запуск перенесён");
  expect(document).not.toHaveTextContent("##");
});

test("пустой запрос не ищется", async () => {
  const { deps, user } = setup();
  expect(screen.getByRole("button", { name: "Найти" })).toBeDisabled();
  await user.type(field(), "   {Enter}");
  expect(deps.searchArchive).not.toHaveBeenCalled();
});

test("фильтр повторяет поиск по выбранному виду", async () => {
  const { deps, user } = setup();
  await user.click(screen.getByRole("radio", { name: "Документы" }));
  expect(deps.searchArchive).not.toHaveBeenCalled();
  await user.type(field(), "сроки{Enter}");
  expect(deps.searchArchive.mock.lastCall?.[0]).toEqual({ query: "сроки", kinds: ["document"] });
  await user.click(screen.getByRole("radio", { name: "Всё" }));
  expect(deps.searchArchive.mock.lastCall?.[0]).toEqual({ query: "сроки" });
});

test("ничего не нашлось", async () => {
  const { user } = setup({ search: () => Promise.resolve({ mode: "hybrid", data: [] }) });
  await user.type(field(), "рецепт борща{Enter}");
  expect(await screen.findByText("Ничего не нашлось по запросу «рецепт борща»")).toBeVisible();
});

test("ответ прежнего запроса не затирает новый", async () => {
  const answers: ((result: SearchResult) => void)[] = [];
  const { user } = setup({
    search: () =>
      new Promise((resolve) => {
        answers.push(resolve);
      }),
  });
  await user.type(field(), "а{Enter}");
  await user.type(field(), "б{Enter}");
  answers[1]?.({ mode: "hybrid", data: [hit({ title: "Новый" })] });
  expect(await screen.findByText("Новый")).toBeVisible();
  answers[0]?.({ mode: "hybrid", data: [hit({ title: "Старый" })] });
  await vi.advanceTimersByTimeAsync(10);
  expect(screen.queryByText("Старый")).not.toBeInTheDocument();
});

test("ошибка с повтором", async () => {
  let failed = false;
  const { user } = setup({
    search: () => {
      if (failed) return Promise.resolve(FOUND);
      failed = true;
      return Promise.reject(new ApiError("БД недоступна", 503));
    },
  });
  await user.type(field(), "сроки{Enter}");
  expect(await screen.findByText("БД недоступна")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Планёрка")).toBeVisible();
  expect(screen.queryByText("БД недоступна")).not.toBeInTheDocument();
});

test("ход индексации обновляется, пока не закончена", async () => {
  let indexed = 94;
  const { deps } = setup({ status: () => Promise.resolve(status({ indexed: indexed++ })) });
  expect(await screen.findByText("Проиндексировано 94 из 96")).toBeVisible();
  await vi.advanceTimersByTimeAsync(20_500);
  await waitFor(() => {
    expect(screen.queryByText(/Проиндексировано/)).not.toBeInTheDocument();
  });
  const { length } = deps.getSearchStatus.mock.calls;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(deps.getSearchStatus.mock.calls).toHaveLength(length);
});

test("источники с ошибкой названы", async () => {
  setup({
    status: () =>
      Promise.resolve(
        status({ failed: [{ kind: "document", id: "d1", title: "Док", message: "длинно" }] }),
      ),
  });
  expect(await screen.findByText(/Не удалось проиндексировать: 1/)).toBeVisible();
  expect(screen.getByText("Док: длинно")).toBeInTheDocument();
});

test("модель поиска не установлена — ищем по словам и говорим, что сделать", async () => {
  setup({ status: () => Promise.resolve(status({ available: false })) });
  expect(await screen.findByText(/Ищу только по словам/)).toBeVisible();
  expect(screen.getByText("ollama pull embeddinggemma")).toBeVisible();
});

test("модель не ответила на этот запрос", async () => {
  const { user } = setup({ search: () => Promise.resolve({ mode: "words", data: [hit()] }) });
  await user.type(field(), "сроки{Enter}");
  expect(await screen.findByText(/Модель поиска не ответила/)).toBeVisible();
});

test("вкладку показали снова: находки на месте, состояние перечитано", async () => {
  const { deps, user, view } = setup();
  await user.type(field(), "сроки{Enter}");
  await screen.findByText("Планёрка");
  view.rerender(<SearchScreen visible={false} deps={deps} />);
  view.rerender(<SearchScreen visible deps={deps} />);
  expect(screen.getByText("Планёрка")).toBeInTheDocument();
  await waitFor(() => {
    expect(deps.getSearchStatus).toHaveBeenCalledTimes(2);
  });
});

test("модель ответа — в раскрываемой строке: искать она не мешает", async () => {
  const deps = {
    searchArchive: () => Promise.resolve(FOUND),
    getSearchStatus: () => Promise.resolve(status()),
  };
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <SearchScreen
      visible
      models={[
        { id: "gemma", kind: "chat" },
        { id: "qwen", kind: "chat" },
      ]}
      deps={deps}
    />,
  );
  const summary = screen.getByText("Ответ модели: gemma");
  expect(screen.getByLabelText("Модель для ответа")).not.toBeVisible();
  await user.click(summary);
  await user.selectOptions(screen.getByLabelText("Модель для ответа"), "qwen");
  expect(screen.getByText("Ответ модели: qwen")).toBeVisible();
});
