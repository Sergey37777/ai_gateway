import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import type * as projectsApi from "../api/projects";
import type { Project } from "../api/projects";
import type { UiConfig } from "../api/types";
import { CloudNames } from "../cloud/label";
import { useProjects } from "./context";
import { material, project } from "./fixtures";
import { ProjectField } from "./ProjectField";
import { ProjectsProvider } from "./ProjectsProvider";
import { ProjectsScreen } from "./ProjectsScreen";

const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: false,
  default_transcription: "whisper-base",
  default_diarization: null,
  models: [
    { id: "gemma", kind: "chat" },
    { id: "claude", kind: "chat", cloud: true },
  ],
  languages: [],
};
const CLOUD: ReadonlySet<string> = new Set(["claude"]);
const PLAN = { kind: "document", id: "d1" } as const;
const MEETING = { kind: "transcription", id: "r1" } as const;

/** Сервер в памяти: список проектов и общие для всех материалы. */
function server(
  initial: Project[] = [project({ items: [PLAN] }), project({ id: "p2", name: "Дом" })],
) {
  let projects = initial;
  const materials = [
    material(),
    material({ ...MEETING, title: "Встреча" }),
    material({ kind: "conversation", id: "c1", title: "Чат о ремонте" }),
    material({ kind: "conversation", id: "a1", title: "Когда запуск?", answer: true }),
  ];
  return {
    getProjects: vi.fn<typeof projectsApi.getProjects>(() => Promise.resolve(projects)),
    getProjectMaterials: vi.fn<typeof projectsApi.getProjectMaterials>(() =>
      Promise.resolve(materials),
    ),
    createProject: vi.fn<typeof projectsApi.createProject>((fields) => {
      const created = project({ ...fields, id: "new", items: [] });
      projects = [...projects, created];
      return Promise.resolve(created);
    }),
    updateProject: vi.fn<typeof projectsApi.updateProject>((id, fields) => {
      projects = projects.map((p) => (p.id === id ? { ...p, ...fields } : p));
      const found = projects.find((p) => p.id === id);
      return found === undefined ? Promise.reject(new Error("нет")) : Promise.resolve(found);
    }),
    deleteProject: vi.fn<typeof projectsApi.deleteProject>((id) => {
      projects = projects.filter((p) => p.id !== id);
      return Promise.resolve();
    }),
    moveItems: vi.fn<typeof projectsApi.moveItems>(() => Promise.resolve()),
  };
}

const SEARCH = {
  searchArchive: () => Promise.resolve({ mode: "hybrid" as const, data: [] }),
  getSearchStatus: () => Promise.reject(new Error("нет индекса")),
};

function setup(id: string | null = null, api = server()) {
  const user = userEvent.setup();
  const view = (projectId: string | null) => (
    <CloudNames.Provider value={CLOUD}>
      <ProjectsProvider deps={api}>
        <ProjectsScreen config={CONFIG} projectId={projectId} deps={{ ...api, search: SEARCH }} />
      </ProjectsProvider>
    </CloudNames.Provider>
  );
  const { rerender } = render(view(id));
  return {
    api,
    user,
    show: (next: string | null) => {
      rerender(view(next));
    },
  };
}

type User = ReturnType<typeof userEvent.setup>;
const openPart = async (user: User, name: RegExp) => {
  await user.click(await screen.findByRole("radio", { name }));
};
const openMenu = async (user: User, name: string) => {
  await user.click(await screen.findByRole("button", { name }));
};

beforeEach(() => {
  window.location.hash = "projects";
  window.confirm = () => true;
});

test("список проектов и создание нового", async () => {
  const { api, user } = setup();
  const link = await screen.findByRole("link", { name: /Сайт/ });
  expect(link).toHaveAttribute("href", "#projects/p1");
  expect(link).toHaveTextContent("1 материал");
  await user.type(screen.getByLabelText("Название нового проекта"), " Ремонт ");
  await user.click(screen.getByRole("button", { name: "Создать" }));
  expect(api.createProject).toHaveBeenCalledWith({ name: "Ремонт" });
  await waitFor(() => {
    expect(window.location.hash).toBe("#projects/new");
  });
});

test("проектов нет — сказано, зачем они", async () => {
  setup(null, server([]));
  expect(await screen.findByText(/Проектов пока нет/)).toBeVisible();
});

test("страница проекта показывает только его материалы", async () => {
  const { user, show } = setup("p1");
  await openPart(user, /^Материалы/);
  const list = await screen.findByRole("list", { name: "Материалы проекта" });
  expect(await within(list).findByRole("link", { name: /План/ })).toHaveAttribute(
    "href",
    "#documents/d1",
  );
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  show("p2");
  expect(await screen.findByText(/В проекте пока пусто/)).toBeVisible();
});

test("старые материалы добавляются сразу несколькими отметками", async () => {
  const { api, user } = setup("p2");
  await openMenu(user, "Добавить в проект");
  await user.click(screen.getByRole("button", { name: "Из архива" }));
  // по умолчанию — то, что ещё не разложено
  expect(await screen.findByRole("checkbox", { name: /Встреча/ })).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: /План/ })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Показать"), "Всё");
  expect(screen.getByRole("checkbox", { name: /План.*сейчас в «Сайт»/ })).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: /План/ }));
  await user.click(screen.getByRole("checkbox", { name: /Когда запуск/ }));
  await user.click(screen.getByRole("button", { name: "Добавить выбранные (2)" }));
  expect(api.moveItems).toHaveBeenCalledWith([PLAN, { kind: "conversation", id: "a1" }], "p2");
  const list = await screen.findByRole("list", { name: "Материалы проекта" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  // ответ по архиву открывается на вкладке поиска
  expect(within(list).getByRole("link", { name: /Когда запуск/ })).toHaveAttribute(
    "href",
    "#search/a1",
  );
});

test("материал убирают из проекта", async () => {
  const { api, user } = setup("p1");
  await openPart(user, /^Материалы \(1\)/);
  await user.click(await screen.findByRole("button", { name: "Убрать «План» из проекта" }));
  expect(api.moveItems).toHaveBeenCalledWith([PLAN], null);
  expect(await screen.findByText(/В проекте пока пусто/)).toBeVisible();
});

test("настройки проекта сохраняются", async () => {
  const { api, user } = setup("p1");
  await openMenu(user, "Действия с проектом");
  await user.click(screen.getByRole("button", { name: "Настроить" }));
  await user.type(screen.getByLabelText("Имена и термины"), "Анна, Фигма");
  await user.type(screen.getByLabelText("Указания для модели"), "Кратко");
  await user.selectOptions(screen.getByLabelText("Модель для вопросов"), "claude");
  expect(screen.getByText(/уходят в интернет/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(api.updateProject).toHaveBeenCalledWith("p1", {
    name: "Сайт",
    hint: "Анна, Фигма",
    instructions: "Кратко",
    model: "claude",
  });
  await waitFor(() => {
    expect(screen.queryByLabelText("Имена и термины")).not.toBeInTheDocument();
  });
  await user.click(screen.getByText("Термины, указания и модель"));
  expect(screen.getByText("Анна, Фигма")).toBeVisible();
});

test("удаление: материалы остаются", async () => {
  const { api, user } = setup("p1");
  const confirm = vi.fn<(message?: string) => boolean>(() => true);
  window.confirm = confirm;
  await openMenu(user, "Действия с проектом");
  await user.click(screen.getByRole("button", { name: "Удалить проект" }));
  expect(confirm.mock.calls[0]?.[0]).toContain("останутся в архиве");
  expect(api.deleteProject).toHaveBeenCalledWith("p1");
  await waitFor(() => {
    expect(window.location.hash).toBe("#projects");
  });
});

test("удалённый проект по старой ссылке", async () => {
  setup("gone");
  expect(await screen.findByText(/Проект не найден/)).toBeVisible();
});

function Target() {
  const { targets } = useProjects();
  return (
    <output>{`запись: ${String(targets.transcription)}, диалог: ${String(targets.conversation)}`}</output>
  );
}

test("новая запись со страницы проекта попадёт в него", async () => {
  const api = server();
  const user = userEvent.setup();
  render(
    <ProjectsProvider deps={api}>
      <Target />
      <ProjectsScreen config={CONFIG} projectId="p1" deps={{ ...api, search: SEARCH }} />
    </ProjectsProvider>,
  );
  await openMenu(user, "Добавить в проект");
  await user.click(screen.getByRole("button", { name: "Новая запись" }));
  expect(screen.getByRole("status")).toHaveTextContent("запись: p1, диалог: null");
  expect(window.location.hash).toBe("#transcribe");
});

test("выбор проекта на материале; ошибка возвращает прежний", async () => {
  const api = server();
  const user = userEvent.setup();
  render(
    <ProjectsProvider deps={api}>
      <ProjectField kind="document" id="d1" />
    </ProjectsProvider>,
  );
  const select = await screen.findByLabelText("Проект");
  expect(select).toHaveDisplayValue("Сайт");
  await user.selectOptions(select, "Дом");
  expect(api.moveItems).toHaveBeenLastCalledWith([PLAN], "p2");
  expect(select).toHaveDisplayValue("Дом");
  await user.selectOptions(select, "Без проекта");
  expect(api.moveItems).toHaveBeenLastCalledWith([PLAN], null);

  api.moveItems.mockRejectedValueOnce(new ApiError("База данных недоступна", 503));
  await user.selectOptions(select, "Дом");
  expect(await screen.findByText("База данных недоступна")).toBeVisible();
  expect(select).toHaveDisplayValue("Без проекта");
});

test("проектов нет — выбора нет", async () => {
  const api = server([]);
  render(
    <ProjectsProvider deps={api}>
      <ProjectField kind="document" id="d1" />
    </ProjectsProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen.queryByLabelText("Проект")).not.toBeInTheDocument();
});

test("список, запрошенный до переноса, его не отменяет", async () => {
  const api = server();
  const user = userEvent.setup();
  render(
    <ProjectsProvider deps={api}>
      <ProjectField kind="document" id="d1" />
    </ProjectsProvider>,
  );
  const select = await screen.findByLabelText("Проект");
  const waiting: ((projects: Project[]) => void)[] = [];
  api.getProjects.mockReturnValueOnce(
    new Promise((resolve) => {
      waiting.push(resolve);
    }),
  );
  act(() => {
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await user.selectOptions(select, "Дом");
  await act(async () => {
    waiting[0]?.([project({ items: [PLAN] }), project({ id: "p2", name: "Дом" })]);
    await Promise.resolve();
  });
  expect(select).toHaveDisplayValue("Дом");
});

test("части проекта: поиск сразу, остальное — переключателем, набранное не теряется", async () => {
  const { user } = setup("p1");
  const field = await screen.findByRole("searchbox", { name: "Что найти" });
  expect(field).toBeVisible();
  await user.type(field, "сроки");
  await openPart(user, /^Материалы/);
  expect(field).not.toBeVisible();
  expect(screen.getByRole("list", { name: "Материалы проекта" })).toBeVisible();
  await openPart(user, /^Поиск/);
  expect(field).toHaveValue("сроки");
});
