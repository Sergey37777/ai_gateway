import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import type * as knowledgeApi from "../api/knowledge";
import type { KnowledgeList, KnowledgePage, KnowledgeProposal } from "../api/knowledge";
import { ProjectsContext, type ProjectsValue } from "../projects/context";
import { project } from "../projects/fixtures";
import { page, proposal } from "./fixtures";
import { KnowledgeScreen } from "./KnowledgeScreen";

const CHANGED = { problem: "Не видит вход", cause: "wincred", solution: "Задать DOCKER_CONFIG" };
const GONE = new ApiError("нет", 404, "knowledge_not_found");
const CONFLICT = new ApiError("Страница изменилась", 409, "knowledge_conflict");

function addition(change: Partial<KnowledgeProposal> = {}): KnowledgeProposal {
  return proposal({
    id: "n2",
    page: page(),
    base_revision: 1,
    sections: CHANGED,
    reason: "нашлась причина",
    ...change,
  });
}

const PROJECTS: ProjectsValue = {
  projects: [project()],
  status: "ready",
  error: null,
  reload: () => undefined,
  put: () => undefined,
  forget: () => undefined,
  move: () => Promise.resolve(true),
  failure: null,
  targets: { transcription: null, document: null, conversation: null },
  setTarget: () => undefined,
};

/** Как сервер: чего нет — 404. */
function find<T extends { id: string }>(items: T[], id: string): Promise<T> {
  const found = items.find((item) => item.id === id);
  return found === undefined ? Promise.reject(GONE) : Promise.resolve(found);
}

interface Options {
  pages?: KnowledgePage[];
  proposals?: KnowledgeProposal[];
  authRequired?: boolean;
  list?: KnowledgeList | null;
  error?: string | null;
}

function setup(hash: { page?: string; proposal?: string } = {}, options: Options = {}) {
  const { pages = [page()], proposals = [proposal(), addition()] } = options;
  const api = {
    getPage: vi.fn<typeof knowledgeApi.getPage>((id) => find(pages, id)),
    getProposal: vi.fn<typeof knowledgeApi.getProposal>((id) => find(proposals, id)),
    acceptProposal: vi.fn<typeof knowledgeApi.acceptProposal>(() =>
      Promise.resolve(page({ id: "k9" })),
    ),
    checkSecrets: vi.fn<typeof knowledgeApi.checkSecrets>(() => Promise.resolve([])),
    rejectProposal: vi.fn<typeof knowledgeApi.rejectProposal>(() => Promise.resolve()),
    savePage: vi.fn<typeof knowledgeApi.savePage>((_id, revision, text) =>
      Promise.resolve(page({ ...text, revision: revision + 1 })),
    ),
    deletePage: vi.fn<typeof knowledgeApi.deletePage>(() => Promise.resolve()),
    setPageProject: vi.fn<typeof knowledgeApi.setPageProject>((_id, id) =>
      Promise.resolve(page({ project: id })),
    ),
    getVersion: vi.fn<typeof knowledgeApi.getVersion>((_id, revision) =>
      Promise.resolve({
        revision,
        author: "Claude",
        reason: "",
        created_at: "2027-01-01T10:00:00Z",
        title: "Старое название",
        sections: {},
        text: "# Старое название",
      }),
    ),
    restoreVersion: vi.fn<typeof knowledgeApi.restoreVersion>(() =>
      Promise.resolve(page({ revision: 3 })),
    ),
  };
  const refresh = vi.fn<() => void>();
  const onDirtyChange = vi.fn<(dirty: boolean) => void>();
  const list = (): KnowledgeList | null =>
    options.list !== undefined
      ? options.list
      : {
          pages,
          proposals: proposals.map(({ id, page: target, title, author, created_at }) => ({
            id,
            page: target?.id ?? null,
            title,
            author,
            created_at,
          })),
        };
  const view = (at: { page?: string; proposal?: string }, visible = true) => (
    <ProjectsContext.Provider value={PROJECTS}>
      <KnowledgeScreen
        list={list()}
        error={options.error ?? null}
        refresh={refresh}
        pageId={at.page ?? null}
        proposalId={at.proposal ?? null}
        authRequired={options.authRequired ?? true}
        visible={visible}
        onDirtyChange={onDirtyChange}
        deps={api}
      />
    </ProjectsContext.Provider>
  );
  const { rerender } = render(view(hash));
  return {
    api,
    refresh,
    onDirtyChange,
    user: userEvent.setup(),
    go: (at: { page?: string; proposal?: string }, visible = true) => {
      rerender(view(at, visible));
    },
  };
}

beforeEach(() => {
  window.location.hash = "#knowledge";
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const button = (name: string) => screen.findByRole("button", { name });

test("список: предложения отдельно, дополнение подписано, страницы ищутся по названию", async () => {
  const { user } = setup({}, { pages: [page(), page({ id: "k2", title: "Ollama" })] });
  const waiting = screen.getByRole("list", { name: "Ждут подтверждения" });
  expect(
    within(waiting)
      .getAllByRole("link")
      .map((a) => a.getAttribute("href")),
  ).toEqual(["#knowledge/proposals/n1", "#knowledge/proposals/n2"]);
  expect(within(waiting).getByText(/Дополнение/)).toBeInTheDocument();
  await user.type(screen.getByRole("searchbox", { name: "Найти по названию" }), "OLLA");
  const pages = screen.getByRole("list", { name: "Страницы" });
  expect(
    within(pages)
      .getAllByRole("link")
      .map((a) => a.textContent),
  ).toEqual([expect.stringContaining("Ollama")]);
});

test("страницы отбираются по проекту", async () => {
  const { user } = setup({}, { pages: [page(), page({ id: "k2", title: "Своя", project: "p1" })] });
  await user.selectOptions(screen.getByRole("combobox", { name: "Проект страниц" }), "p1");
  const pages = screen.getByRole("list", { name: "Страницы" });
  expect(within(pages).getAllByRole("link")).toHaveLength(1);
  expect(within(pages).getByText("Своя")).toBeInTheDocument();
});

test("пустая база объясняет, что делать; без ключа — предупреждение", () => {
  setup({}, { pages: [], proposals: [], authRequired: false });
  expect(screen.getByText("В базе знаний пока пусто")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Подключение" })).toHaveAttribute("href", "#connect");
  expect(screen.getByText(/AIGW_API_KEY/)).toBeInTheDocument();
});

test("новое предложение: автор, похожие, секрет, что не указано, кто прочитает", async () => {
  setup(
    { proposal: "n1" },
    {
      proposals: [
        proposal({ similar: [{ id: "k7", title: "Docker Desktop" }], warnings: ["solution"] }),
      ],
    },
  );
  expect(await screen.findByText(/по словам агента/)).toHaveTextContent(
    "Claude Opus 5.6, Claude Code",
  );
  expect(screen.getByRole("link", { name: "Docker Desktop" })).toHaveAttribute(
    "href",
    "#knowledge/k7",
  );
  expect(screen.getByRole("alert")).toHaveTextContent("«Решение»");
  expect(screen.getByText(/Не указано: как проверить, версии и условия/)).toBeInTheDocument();
  expect(screen.getByText(/с облачной моделью/)).toBeInTheDocument();
  expect(screen.queryByText(/AIGW_API_KEY/)).not.toBeInTheDocument();
});

test("принять новое: показанный текст, проект, переход на страницу", async () => {
  const { api, user, refresh } = setup({ proposal: "n1" });
  await user.selectOptions(await screen.findByRole("combobox", { name: "Проект" }), "p1");
  await user.click(await button("Принять"));
  const { title, sections } = proposal();
  expect(api.acceptProposal).toHaveBeenCalledWith("n1", null, { title, sections }, "p1");
  await waitFor(() => {
    expect(window.location.hash).toBe("#knowledge/k9");
  });
  expect(refresh).toHaveBeenCalled();
});

test("дополнение: только изменённое, с разницей и причиной", async () => {
  setup({ proposal: "n2" });
  const changes = await screen.findByRole("region", { name: "Изменения" });
  expect(
    within(changes)
      .getAllByRole("heading")
      .map((h) => h.textContent),
  ).toEqual(["Причина"]);
  expect(within(changes).getByText("wincred").tagName).toBe("INS");
  expect(screen.getByText(/нашлась причина/)).toBeInTheDocument();
  expect(screen.queryByText(/изменилась после предложения/)).not.toBeInTheDocument();
  expect(screen.queryByRole("combobox", { name: "Проект" })).not.toBeInTheDocument();
});

test("страница изменилась после предложения — об этом сказано", async () => {
  setup({ proposal: "n2" }, { proposals: [addition({ page: page({ revision: 2 }) })] });
  expect(await screen.findByText(/изменилась после предложения/)).toBeInTheDocument();
});

test("исправить и принять: уходит исправленное и версия с экрана", async () => {
  const { api, user } = setup({ proposal: "n2" });
  await user.click(await button("Исправить"));
  const solution = screen.getByRole("textbox", { name: /^Решение/ });
  await user.clear(solution);
  expect(screen.getByRole("button", { name: "Принять" })).toBeDisabled();
  expect(screen.getByText("Заполните «Решение»")).toBeInTheDocument();
  await user.type(solution, "Новые шаги");
  await user.click(await button("Принять"));
  expect(api.acceptProposal).toHaveBeenCalledWith(
    "n2",
    1,
    { title: "Docker из SSH", sections: { ...CHANGED, solution: "Новые шаги" } },
    null,
  );
});

test("предупреждение о пароле следует за правкой", async () => {
  const suspect = addition({ warnings: ["title", "cause"] });
  const { api, user } = setup({ proposal: "n2" }, { proposals: [suspect] });
  expect(await screen.findByRole("alert")).toHaveTextContent("«Название», «Причина»");
  await user.click(await button("Исправить"));
  const cause = screen.getByRole("textbox", { name: /^Причина/ });
  await user.clear(cause);
  await user.type(cause, "хранилище");
  await waitFor(() => {
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  // проверяется только то, что меняет дополнение: прежний текст страницы уже принят
  expect(api.checkSecrets).toHaveBeenLastCalledWith({
    title: "",
    sections: { cause: "хранилище" },
  });

  api.checkSecrets.mockResolvedValue(["solution"]);
  await user.type(screen.getByRole("textbox", { name: /^Решение/ }), " password=Qwerty123");
  expect(await screen.findByRole("alert")).toHaveTextContent("«Решение»");
  // проверить не удалось — прежнее предупреждение остаётся
  api.checkSecrets.mockRejectedValue(new ApiError("Шлюз недоступен", null));
  const calls = api.checkSecrets.mock.calls.length;
  await user.type(screen.getByRole("textbox", { name: /^Решение/ }), "4");
  await waitFor(() => {
    expect(api.checkSecrets.mock.calls.length).toBeGreaterThan(calls);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("«Решение»");
  // правку отменили — снова то, что в предложении
  await user.click(await button("Отменить правку"));
  expect(screen.getByRole("alert")).toHaveTextContent("«Название», «Причина»");
});

test("конфликт: предложение перечитано, исправленный текст остался", async () => {
  const { api, user } = setup({ proposal: "n2" });
  await user.click(await button("Исправить"));
  const cause = screen.getByRole("textbox", { name: /^Причина/ });
  await user.clear(cause);
  await user.type(cause, "хранилище");
  api.acceptProposal.mockRejectedValueOnce(CONFLICT);
  api.getProposal.mockResolvedValueOnce(addition({ page: page({ revision: 2 }) }));
  await user.click(await button("Принять"));
  expect(await screen.findByText(/Сверьте изменения и примите ещё раз/)).toBeInTheDocument();
  expect(screen.getByRole("textbox", { name: /^Причина/ })).toHaveValue("хранилище");
  await user.click(await button("Принять"));
  expect(api.acceptProposal).toHaveBeenLastCalledWith(
    "n2",
    2,
    { title: "Docker из SSH", sections: { ...CHANGED, cause: "хранилище" } },
    null,
  );
});

test("страницу удалили, пока открыто дополнение: сообщение и новый список", async () => {
  const { api, user, refresh } = setup({ proposal: "n2" });
  const accept = await button("Принять");
  refresh.mockClear();
  api.acceptProposal.mockRejectedValueOnce(GONE);
  await user.click(accept);
  expect(await screen.findByText(/больше нет/)).toBeInTheDocument();
  expect(refresh).toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Принять" })).not.toBeInTheDocument();
});

test("другая ошибка: сообщение, предложение остаётся", async () => {
  const { api, user } = setup({ proposal: "n1" });
  api.acceptProposal.mockRejectedValueOnce(new ApiError("База данных недоступна", 503));
  await user.click(await button("Принять"));
  expect(await screen.findByText("База данных недоступна")).toBeInTheDocument();
  expect(await button("Принять")).toBeEnabled();
});

test("отклонение — только после подтверждения", async () => {
  const { api, user, refresh } = setup({ proposal: "n1" });
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  await user.click(await button("Отклонить"));
  expect(api.rejectProposal).not.toHaveBeenCalled();
  refresh.mockClear();
  await user.click(await button("Отклонить"));
  expect(api.rejectProposal).toHaveBeenCalledWith("n1");
  await waitFor(() => {
    expect(refresh).toHaveBeenCalled();
  });
  expect(window.location.hash).toBe("#knowledge");
});

test("страница: правка сохраняется с её версией", async () => {
  const { api, user, onDirtyChange } = setup({ page: "k1" });
  await user.click(await button("Изменить"));
  const title = screen.getByRole("textbox", { name: /^Название/ });
  await user.type(title, "!");
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await user.click(await button("Сохранить"));
  expect(api.savePage).toHaveBeenCalledWith("k1", 1, {
    title: "Docker из SSH!",
    sections: page().sections,
  });
  await waitFor(() => {
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
  expect(screen.queryByRole("textbox", { name: /^Название/ })).not.toBeInTheDocument();
});

test("несохранённое переживает переход к другой странице и вкладке", async () => {
  const { user, go, onDirtyChange } = setup(
    { page: "k1" },
    { pages: [page(), page({ id: "k2", title: "Другая" })] },
  );
  await user.click(await button("Изменить"));
  await user.type(screen.getByRole("textbox", { name: /^Название/ }), " и Windows");
  go({ page: "k2" });
  expect(await button("Изменить")).toBeInTheDocument();
  go({ page: "k2" }, false);
  go({ page: "k1" });
  expect(await screen.findByRole("textbox", { name: /^Название/ })).toHaveValue(
    "Docker из SSH и Windows",
  );
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await user.click(await button("Отменить"));
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
});

test("конфликт правки: текст остаётся, видно отличие от нынешней страницы", async () => {
  const { api, user } = setup({ page: "k1" });
  await user.click(await button("Изменить"));
  await user.type(screen.getByRole("textbox", { name: /^Причина/ }), "wincred");
  api.savePage.mockRejectedValueOnce(CONFLICT);
  api.getPage.mockResolvedValueOnce(
    page({ revision: 2, sections: { ...page().sections, applies_to: "29.1" } }),
  );
  await user.click(await button("Сохранить"));
  const changes = await screen.findByRole("region", { name: "Изменения" });
  expect(
    within(changes)
      .getAllByRole("heading")
      .map((h) => h.textContent),
  ).toEqual(["Причина", "Версии и условия"]);
  await user.click(await button("Сохранить"));
  expect(api.savePage).toHaveBeenLastCalledWith("k1", 2, expect.anything());
});

test("версии: посмотреть и вернуть", async () => {
  const versions = [
    { revision: 2, author: "", reason: "", created_at: "2027-01-01T11:00:00Z" },
    { revision: 1, author: "Claude", reason: "", created_at: "2027-01-01T10:00:00Z" },
  ];
  const { api, user } = setup({ page: "k1" }, { pages: [page({ revision: 2, versions })] });
  const list = await screen.findByRole("list", { name: "Версии" });
  expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("вы");
  await user.click(within(list).getByRole("button", { name: "Показать версию 1" }));
  expect(await screen.findByRole("heading", { name: "Старое название" })).toBeInTheDocument();
  await user.click(await button("Вернуть версию 1"));
  expect(api.restoreVersion).toHaveBeenCalledWith("k1", 2, 1);
});

test("проект и удаление страницы", async () => {
  const { api, user } = setup({ page: "k1" });
  await user.selectOptions(await screen.findByRole("combobox", { name: "Проект" }), "p1");
  expect(api.setPageProject).toHaveBeenCalledWith("k1", "p1");
  await user.click(await button("Действия со страницей"));
  await user.click(await button("Удалить"));
  expect(api.deletePage).toHaveBeenCalledWith("k1");
  await waitFor(() => {
    expect(window.location.hash).toBe("#knowledge");
  });
});

test("ещё не в поиске — сказано и перепроверяется, пока экран открыт", async () => {
  vi.useFakeTimers();
  try {
    const { api, go } = setup({ page: "k1" }, { pages: [page({ searchable: false })] });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByText(/ещё не в поиске/)).toBeInTheDocument();
    api.getPage.mockResolvedValue(page());
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(screen.queryByText(/ещё не в поиске/)).not.toBeInTheDocument();
    const calls = api.getPage.mock.calls.length;
    go({ page: "k1" }, false);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.getPage.mock.calls).toHaveLength(calls);
  } finally {
    vi.useRealTimers();
  }
});

test("список не загрузился — ошибка и повтор", async () => {
  const { user, refresh } = setup({}, { list: null, error: "Шлюз недоступен" });
  expect(screen.getByRole("alert")).toHaveTextContent("Шлюз недоступен");
  await user.click(await button("Повторить"));
  expect(refresh).toHaveBeenCalled();
});

test("в списке версия новее открытой — страница перечитывается", async () => {
  const pages = [page()];
  const { api, go } = setup({ page: "k1" }, { pages });
  await button("Изменить");
  expect(api.getPage).toHaveBeenCalledTimes(1);
  pages[0] = page({ revision: 2, title: "Новое название" });
  go({ page: "k1" });
  expect(await screen.findByRole("heading", { name: "Новое название" })).toBeInTheDocument();
});

test("страница изменилась, пока её правили: предупреждение до сохранения", async () => {
  const pages = [page()];
  const { api, user, go } = setup({ page: "k1" }, { pages });
  await user.click(await button("Изменить"));
  await user.type(screen.getByRole("textbox", { name: /^Причина/ }), "моя причина");
  // например, приняли дополнение к этой же странице и вернулись
  go({ proposal: "n2" });
  await button("Принять");
  pages[0] = page({ revision: 2, sections: { ...page().sections, applies_to: "29.1" } });
  go({ page: "k1" });
  const changes = await screen.findByRole("region", { name: "Изменения" });
  expect(within(changes).getByRole("heading", { name: "Версии и условия" })).toBeInTheDocument();
  expect(screen.getByText(/при сохранении он её заменит/)).toBeInTheDocument();
  await user.click(await button("Сохранить"));
  expect(api.savePage).toHaveBeenLastCalledWith("k1", 2, expect.anything());
});

test("страницу удалили во время правки: форма не держит портал «несохранённым»", async () => {
  const { api, user, onDirtyChange } = setup({ page: "k1" });
  await user.click(await button("Изменить"));
  await user.type(screen.getByRole("textbox", { name: /^Название/ }), "!");
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  api.savePage.mockRejectedValueOnce(GONE);
  await user.click(await button("Сохранить"));
  expect(await screen.findByText(/больше нет/)).toBeInTheDocument();
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
});
