import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CatalogItem, GpuInfo, InstalledModel, ModelDetails, ModelList } from "../api/models";
import type { UiConfig } from "../api/types";
import { ModelsScreen } from "./ModelsScreen";

const GIB = 1024 ** 3;
const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: false,
  default_transcription: "whisper",
  default_diarization: null,
  models: [
    { id: "whisper", kind: "transcription" },
    { id: "gemma4-12b", kind: "chat", context_length: 32768 },
  ],
  languages: [],
};
const GPU: GpuInfo = {
  gpu: { name: "RTX 5070 Ti", total_mb: 16384, used_mb: 2048 },
  baseline_mb: 2048,
  baseline_known: true,
  whisper_mb: 2048,
};
const EMPTY: ModelList = { data: [], installs: [], ollama: [] };

function item(title: string, patch: Partial<CatalogItem> = {}): CatalogItem {
  return {
    source: `hf.co/${title}`,
    title,
    downloads: 1000,
    likes: 1,
    context_length: 131072,
    gated: false,
    ...patch,
  };
}

function details(source: string, gb: number, patch: Partial<ModelDetails> = {}): ModelDetails {
  return {
    source,
    context_length: 131072,
    vision: false,
    sharded: false,
    variants: [
      { source: `${source}:Q4_K_M`, tag: "Q4_K_M", size: gb * GIB, base_bytes: (gb + 1) * GIB },
    ],
    context: [
      { tokens: 32768, bytes: 2 * GIB },
      { tokens: 131072, bytes: 8 * GIB },
    ],
    ...patch,
  };
}

const INSTALLED: InstalledModel = {
  name: "qwen",
  source: "hf.co/u/Small-GGUF:Q4_K_M",
  context_length: 32768,
  max_context_length: 40960,
  size: 5 * GIB,
  checking: false,
  partly_in_ram: false,
  check: { vram_mb: 7168, tokens_per_second: 80.4, error: null },
};

type Deps = NonNullable<Parameters<typeof ModelsScreen>[0]["deps"]>;

function setup(patch: Deps = {}) {
  const deps = {
    getGpu: vi.fn<() => Promise<GpuInfo>>(() => Promise.resolve(GPU)),
    listModels: vi.fn<() => Promise<ModelList>>(() => Promise.resolve(EMPTY)),
    searchCatalog: vi.fn<() => Promise<CatalogItem[]>>(() =>
      Promise.resolve([
        item("u/Small-GGUF"),
        item("u/Huge-GGUF"),
        item("u/Sharded-GGUF"),
        item("u/Gated-GGUF", { gated: true }),
      ]),
    ),
    getModelDetails: vi.fn<(source: string) => Promise<ModelDetails>>((source) =>
      Promise.resolve(
        source.includes("Sharded")
          ? details(source, 1, { variants: [], sharded: true })
          : details(source, source.includes("Huge") ? 60 : 5),
      ),
    ),
    installModel: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    setModelContext: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    checkModel: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    deleteModel: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    ...patch,
  };
  const onModelsChange = vi.fn<() => void>();
  render(<ModelsScreen config={CONFIG} onModelsChange={onModelsChange} deps={deps} />);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  return { deps, onModelsChange, user };
}

const openPart = async (user: ReturnType<typeof setup>["user"], name: string) => {
  await user.click(screen.getByRole("radio", { name }));
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("бюджет и каталог: по умолчанию видны только модели, которые помещаются", async () => {
  const { user, deps } = setup();
  expect(await screen.findByText("Для модели — 12 ГБ")).toBeInTheDocument();
  expect(await screen.findByText("Поместится")).toBeInTheDocument();
  // 5+1 ГБ весов и буферов: окно 131k (ещё 8 ГБ) уже не помещается
  expect(screen.getByText("Q4_K_M, 5 ГБ · окно до 32k")).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.queryByText("Huge")).not.toBeInTheDocument();
  });
  expect(screen.queryByText("Gated")).not.toBeInTheDocument();
  await user.click(screen.getByLabelText("Только те, что поместятся"));
  expect(screen.getByText("Слишком большая")).toBeInTheDocument();
  expect(screen.getByText(/Файлы разбиты на части/)).toBeInTheDocument();
  expect(screen.getByText("По заявке")).toBeInTheDocument();
  // закрытую модель не спрашивали, остальные — по разу
  expect(deps.getModelDetails).toHaveBeenCalledTimes(3);
});

test("без запаса под распознавание окно больше; выбор запоминается", async () => {
  const { user } = setup();
  await screen.findByText("Q4_K_M, 5 ГБ · окно до 32k");
  await user.click(screen.getByLabelText("Оставить место для распознавания речи"));
  expect(screen.getByText("Для модели — 14 ГБ")).toBeInTheDocument();
  expect(screen.getByText("Q4_K_M, 5 ГБ · окно до 128k")).toBeInTheDocument();
  expect(window.localStorage.getItem("aigw.models.settings")).toContain('"keepWhisper":false');
});

test("установка: окно, раскладка памяти, имя", async () => {
  const { user, deps } = setup();
  await screen.findByText("Поместится");
  await openPart(user, "Каталог");
  await user.click(screen.getByRole("button", { name: "Выбрать Small-GGUF" }));
  expect(screen.getByText(/Нужно 8 ГБ: целиком на видеокарте/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Окно контекста"), "131072");
  expect(screen.getByText(/Нужно 14 ГБ: часть уйдёт в RAM/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Окно контекста"), "32768");
  const name = screen.getByLabelText("Имя в шлюзе");
  expect(name).toHaveValue("small-q4_k_m");
  await user.clear(name);
  await user.type(name, "gemma4-12b");
  expect(screen.getByText("Имя уже занято")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Установить — 5 ГБ" })).toBeDisabled();
  await user.clear(name);
  await user.type(name, "small");
  await user.click(screen.getByRole("button", { name: "Установить — 5 ГБ" }));
  expect(deps.installModel).toHaveBeenCalledWith({
    source: "hf.co/u/Small-GGUF:Q4_K_M",
    name: "small",
    context_length: 32768,
  });
  // ход установки — среди установленных
  await waitFor(() => {
    expect(screen.getByRole("radio", { name: "Установленные" })).toBeChecked();
  });
  // введённое имя теперь занято — поле не остаётся красным
  await waitFor(() => {
    expect(name).toHaveValue("small-q4_k_m");
  });
});

test("ход установки опрашивается, готовая модель сообщается остальным экранам", async () => {
  const install = {
    name: "qwen",
    source: "s",
    stage: "downloading",
    completed: 2 * GIB,
    total: 5 * GIB,
    error: null,
  } as const;
  const listModels = vi
    .fn<() => Promise<ModelList>>()
    .mockResolvedValueOnce({ ...EMPTY, installs: [install] })
    .mockResolvedValue({ ...EMPTY, data: [INSTALLED] });
  const { onModelsChange } = setup({ listModels });
  expect(await screen.findByText("Скачивается — 2 ГБ из 5 ГБ, 40%")).toBeInTheDocument();
  expect(onModelsChange).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1600));
  expect(await screen.findByText("7 ГБ видеопамяти · 80 токенов/с")).toBeInTheDocument();
  expect(onModelsChange).toHaveBeenCalledTimes(1);
  // работы больше нет — опрос прекращается
  const calls = listModels.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(listModels).toHaveBeenCalledTimes(calls);
});

test("управление: окно, проверка, удаление с подтверждением, неудачная установка", async () => {
  const failed = {
    name: "broken",
    source: "s",
    stage: "failed",
    completed: 0,
    total: 0,
    error: "нет места",
  } as const;
  const list: ModelList = {
    data: [INSTALLED, { ...INSTALLED, name: "ram", partly_in_ram: true }],
    installs: [failed],
    ollama: [{ source: "llama:8b", size: 5 * GIB }],
  };
  const { user, deps } = setup({ listModels: () => Promise.resolve(list) });
  expect(await screen.findByText("Не установилась: нет места")).toBeInTheDocument();
  expect(screen.getByText(/часть модели в RAM — уменьшите окно/)).toBeInTheDocument();
  expect(screen.getByText("окно 32k · задана в models.yaml")).toBeInTheDocument();
  const context = screen.getByLabelText("Окно qwen");
  expect(
    within(context)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["окно 4k", "окно 8k", "окно 16k", "окно 32k", "окно 40k"]);
  await user.selectOptions(context, "8192");
  expect(deps.setModelContext).toHaveBeenCalledWith("qwen", 8192);
  await user.click(screen.getByRole("button", { name: "Проверить qwen" }));
  expect(deps.checkModel).toHaveBeenCalledWith("qwen");
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await user.click(screen.getByRole("button", { name: "Удалить qwen" }));
  expect(deps.deleteModel).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(screen.getByRole("button", { name: "Удалить qwen" }));
  expect(deps.deleteModel).toHaveBeenCalledWith("qwen");
  // неудачную установку убирают без вопросов: удалять нечего
  confirm.mockClear();
  await user.click(screen.getByRole("button", { name: "Убрать" }));
  expect(deps.deleteModel).toHaveBeenLastCalledWith("broken");
  expect(confirm).not.toHaveBeenCalled();
  // модель из Ollama открывается в каталоге сразу с формой
  await user.click(screen.getByRole("button", { name: "Добавить llama:8b" }));
  expect(await screen.findByLabelText("Имя в шлюзе")).toBeVisible();
  expect(deps.getModelDetails).toHaveBeenLastCalledWith("llama:8b");
});

test("поиск по имени Ollama не ходит в каталог; сбой каталога — повтор", async () => {
  const searchCatalog = vi
    .fn<() => Promise<CatalogItem[]>>()
    .mockRejectedValueOnce(new Error("Hugging Face не отвечает"))
    .mockResolvedValue([item("u/Small-GGUF")]);
  const { user, deps } = setup({ searchCatalog });
  await openPart(user, "Каталог");
  await user.click(await screen.findByRole("button", { name: "Повторить" }));
  expect(await screen.findByText("Small")).toBeInTheDocument();
  const calls = searchCatalog.mock.calls.length;
  await user.type(screen.getByLabelText("Поиск моделей"), "gemma4:26b");
  await waitFor(() => {
    expect(deps.getModelDetails).toHaveBeenLastCalledWith("gemma4:26b");
  });
  expect(await screen.findByLabelText("Окно контекста")).toBeInTheDocument();
  expect(searchCatalog).toHaveBeenCalledTimes(calls);
});

test("нет видеокарты — объём задаётся руками", async () => {
  const { user } = setup({
    getGpu: () => Promise.resolve({ ...GPU, gpu: null, baseline_mb: 0 }),
  });
  expect(await screen.findByText("Видеокарта не найдена")).toBeInTheDocument();
  const field = screen.getByLabelText("Видеопамять, ГБ");
  await user.clear(field);
  await user.type(field, "24");
  expect(screen.getByText("Для модели — 22 ГБ")).toBeInTheDocument();
});
