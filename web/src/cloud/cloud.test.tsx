import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { parseCloud, type CloudOffer, type CloudState } from "../api/cloud";
import { ApiError } from "../api/errors";
import type { UiConfig } from "../api/types";
import { questionSettings } from "../chat/questionSettings";
import { storeSettings } from "../chat/storedSettings";
import { agentModel } from "../connect/opencode";
import { CloudSection } from "./CloudSection";
import { cloudName, priceText, searchOffers } from "./offers";

const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: true,
  default_transcription: "whisper",
  default_diarization: null,
  models: [{ id: "gemma", kind: "chat", context_length: 32768 }],
  languages: [],
};
const OFF: CloudState = {
  connected: false,
  key_hint: null,
  key_from_env: false,
  monthly_limit_usd: 10,
  spent_usd: null,
  private: true,
  error: null,
  models: [],
};
const ON: CloudState = { ...OFF, connected: true, key_hint: "7777", spent_usd: 1.5 };
const offer = (id: string, title: string, price: number): CloudOffer => ({
  id,
  title,
  context_length: 200_000,
  input_price: price,
  output_price: price * 5,
  vision: false,
  tools: true,
});
const OFFERS = [
  offer("anthropic/claude-sonnet", "Claude Sonnet", 3),
  offer("z-ai/glm:free", "GLM", 0),
];

const isCloud = (name: string) => name === "claude";

function setup(first: CloudState, config = CONFIG) {
  let state = first;
  const set = (patch: Partial<CloudState>) => {
    state = { ...state, ...patch };
    return Promise.resolve(state);
  };
  const deps = {
    getCloud: vi.fn<() => Promise<CloudState>>(() => Promise.resolve(state)),
    getCloudCatalog: vi.fn<() => Promise<CloudOffer[]>>(() => Promise.resolve(OFFERS)),
    setCloudKey: vi.fn<(key: string) => Promise<CloudState>>(() =>
      set({ ...ON, models: state.models }),
    ),
    removeCloudKey: vi.fn<() => Promise<void>>(() =>
      set({ connected: false }).then(() => undefined),
    ),
    configureCloud: vi.fn<(patch: Partial<CloudState>) => Promise<CloudState>>(
      (patch: Partial<CloudState>) => set(patch),
    ),
    addCloudModel: vi.fn<(model: string, name: string) => Promise<void>>(
      (model: string, name: string) =>
        set({ models: [{ ...offer(model, model, 3), model, name }] }).then(() => undefined),
    ),
    deleteCloudModel: vi.fn<(name: string) => Promise<void>>(() =>
      set({ models: [] }).then(() => undefined),
    ),
  };
  const onModelsChange = vi.fn<() => void>();
  render(<CloudSection config={config} onModelsChange={onModelsChange} deps={deps} />);
  return { deps, onModelsChange, user: userEvent.setup() };
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

test("подключение: ключ уходит на шлюз и исчезает из поля, каталог открывается", async () => {
  const { deps, onModelsChange, user } = setup(OFF);
  await user.type(await screen.findByLabelText("Ключ OpenRouter"), "sk-or-v1-abc");
  expect(deps.getCloudCatalog).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Подключить" }));
  expect(deps.setCloudKey).toHaveBeenCalledWith("sk-or-v1-abc");
  expect(await screen.findByText(/потрачено 1,5 \$ из 10 \$/)).toBeInTheDocument();
  expect(await screen.findByText("Claude Sonnet")).toBeInTheDocument();
  expect(onModelsChange).toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain("sk-or-v1-abc");
});

test("неверный ключ — сообщение, поле остаётся", async () => {
  const { deps, user } = setup(OFF);
  deps.setCloudKey.mockRejectedValueOnce(new ApiError("OpenRouter не принял ключ", 502));
  await user.type(await screen.findByLabelText("Ключ OpenRouter"), "sk-or-v1-bad");
  await user.click(screen.getByRole("button", { name: "Подключить" }));
  expect(await screen.findByText(/OpenRouter не принял ключ/)).toBeInTheDocument();
  expect(screen.getByLabelText("Ключ OpenRouter")).toHaveValue("sk-or-v1-bad");
});

test("поиск, добавление и удаление модели", async () => {
  const { deps, onModelsChange, user } = setup(ON);
  await screen.findByText("GLM");
  await user.type(screen.getByLabelText("Поиск облачных моделей"), "claude");
  expect(screen.queryByText("GLM")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Добавить Claude Sonnet" }));
  expect(deps.addCloudModel).toHaveBeenCalledWith("anthropic/claude-sonnet", "claude-sonnet");
  const added = await screen.findByRole("list", { name: "Добавленные облачные модели" });
  expect(within(added).getByText("claude-sonnet")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Добавить Claude Sonnet" })).toBeDisabled();
  await waitFor(() => {
    expect(onModelsChange).toHaveBeenCalledTimes(1);
  });
  await user.click(screen.getByRole("button", { name: "Убрать claude-sonnet" }));
  await waitFor(() => {
    expect(screen.queryByRole("list", { name: "Добавленные облачные модели" })).toBeNull();
  });
});

test("предел трат: дробь с запятой, пустое поле не сохраняется", async () => {
  const { deps, user } = setup(ON);
  const input = await screen.findByLabelText("Предел в месяц, $");
  await user.clear(input);
  expect(screen.getByRole("button", { name: "Сохранить" })).toBeDisabled();
  await user.type(input, "2,5");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(deps.configureCloud).toHaveBeenCalledWith({ monthly_limit_usd: 2.5 });
  expect(await screen.findByText(/из 2,5 \$/)).toBeInTheDocument();
});

test("шлюз без ключа — предупреждение; ключ из окружения нельзя отключить", async () => {
  setup({ ...ON, key_from_env: true }, { ...CONFIG, auth_required: false });
  expect(await screen.findByText(/доступны каждому в вашей сети/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Отключить ключ/ })).not.toBeInTheDocument();
});

test("цены, поиск, имена, разбор ответа", () => {
  expect(priceText({ input_price: 0.15, output_price: 0.6 })).toBe(
    "вход 0,15 $, выход 0,6 $ за млн токенов",
  );
  expect(priceText({ input_price: 0, output_price: 0 })).toBe("бесплатно");
  expect(searchOffers(OFFERS, "", true).map((o) => o.id)).toEqual(["z-ai/glm:free"]);
  expect(searchOffers(OFFERS, "sonnet anthropic", false)).toHaveLength(1);
  expect(cloudName("z-ai/glm:free", new Set(["glm-free"]))).toBe("glm-free-2");
  expect(() => parseCloud({ connected: true })).toThrow("Некорректный ответ");
});

test("облачная модель не подставляется сама, пока есть локальная", () => {
  storeSettings({
    model: "claude",
    system_prompt: "",
    temperature: null,
    max_tokens: null,
    reasoning_effort: null,
  });
  // выбор в чате действительно запомнен: без признака облака подставился бы он
  expect(questionSettings(["gemma", "claude"]).model).toBe("claude");
  expect(questionSettings(["claude", "gemma"], isCloud).model).toBe("gemma");
  expect(questionSettings(["claude"], isCloud).model).toBe("claude");
  expect(
    agentModel([
      { id: "gemma", kind: "chat", context_length: 32768 },
      { id: "claude", kind: "chat", context_length: 1_000_000, cloud: true },
    ]),
  ).toBe("gemma");
});
