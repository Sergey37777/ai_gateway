import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { ApiError } from "../api/errors";
import {
  parseGateway,
  type addGatewayModel,
  type checkGatewayModel,
  type createGateway,
  type deleteGateway,
  type deleteGatewayModel,
  type Gateway,
  type GatewayCatalog,
  type updateGateway,
} from "../api/gateways";
import type { UiConfig, UiModel } from "../api/types";
import { CloudNames, GatewayNames, useModelLabel } from "../cloud/label";
import { ConfigBlock } from "../connect/ConfigBlock";
import { CloudNotice } from "../record/CloudNotice";
import { GatewaysSection } from "./GatewaysSection";

const CONFIG: UiConfig = {
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: true,
  default_transcription: "whisper",
  default_diarization: null,
  models: [{ id: "gpt", kind: "chat", context_length: 32768 }],
  languages: [],
};
const MINE: Gateway = {
  id: "g1",
  name: "Мой",
  url: "https://a.example/v1",
  key_hint: "a1b2",
  models: [],
};
const CLAUDE = { name: "claude", model: "vendor/claude", context_length: 200_000 };
const LISTED: GatewayCatalog = {
  listed: true,
  data: [
    { id: "vendor/gpt", context_length: 128_000 },
    { id: "vendor/new", context_length: null },
  ],
};

function setup(first: Gateway[], options: { config?: UiConfig; catalog?: GatewayCatalog } = {}) {
  let state = first;
  const set = (next: Gateway[]) => {
    state = next;
    return Promise.resolve();
  };
  const each = (patch: (gateway: Gateway) => Partial<Gateway>) =>
    set(state.map((gateway) => ({ ...gateway, ...patch(gateway) })));
  const deps = {
    getGateways: vi.fn<() => Promise<Gateway[]>>(() => Promise.resolve(state)),
    createGateway: vi.fn<typeof createGateway>(({ name, url }) =>
      set([...state, { ...MINE, name, url }]),
    ),
    updateGateway: vi.fn<typeof updateGateway>((_id, { name, url }) => each(() => ({ name, url }))),
    deleteGateway: vi.fn<typeof deleteGateway>(() => set([])),
    getGatewayCatalog: vi.fn<() => Promise<GatewayCatalog>>(() =>
      Promise.resolve(options.catalog ?? LISTED),
    ),
    addGatewayModel: vi.fn<typeof addGatewayModel>((_id, model) =>
      each((gateway) => ({ models: [...gateway.models, model] })),
    ),
    deleteGatewayModel: vi.fn<typeof deleteGatewayModel>(() => each(() => ({ models: [] }))),
    checkGatewayModel: vi.fn<typeof checkGatewayModel>(() =>
      Promise.resolve({ reply: "ок", model: "vendor/claude" }),
    ),
  };
  const onModelsChange = vi.fn<() => void>();
  render(
    <GatewaysSection
      config={options.config ?? CONFIG}
      onModelsChange={onModelsChange}
      deps={deps}
    />,
  );
  return { deps, onModelsChange, user: userEvent.setup() };
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("подключение: ключ уходит на сервер и исчезает со страницы", async () => {
  const { deps, onModelsChange, user } = setup([]);
  await user.click(await screen.findByRole("button", { name: "Добавить шлюз" }));
  await user.type(screen.getByLabelText("Название"), "Мой");
  await user.type(screen.getByLabelText("Ссылка"), "https://a.example");
  await user.type(screen.getByLabelText("Ключ"), "secret-key");
  await user.click(screen.getByRole("button", { name: "Подключить" }));
  expect(deps.createGateway).toHaveBeenCalledWith({
    name: "Мой",
    url: "https://a.example",
    key: "secret-key",
  });
  expect(await screen.findByRole("heading", { name: "Мой" })).toBeVisible();
  expect(screen.queryByLabelText("Ссылка")).toBeNull();
  expect(document.body.innerHTML).not.toContain("secret-key");
  expect(onModelsChange).toHaveBeenCalled();
  // список моделей у шлюза сам не запрашивается
  expect(deps.getGatewayCatalog).not.toHaveBeenCalled();
});

test("ошибка подключения: введённое не теряется", async () => {
  const { deps, user } = setup([]);
  deps.createGateway.mockRejectedValueOnce(new ApiError("Шлюз «Мой» не принял ключ", 502));
  await user.click(await screen.findByRole("button", { name: "Добавить шлюз" }));
  await user.type(screen.getByLabelText("Название"), "Мой");
  await user.type(screen.getByLabelText("Ссылка"), "http://a.example");
  expect(screen.queryByText(/без шифрования/)).toBeNull();
  await user.type(screen.getByLabelText("Ключ"), "bad");
  expect(screen.getByText(/без шифрования/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Подключить" }));
  expect(await screen.findByText(/не принял ключ/)).toBeVisible();
  expect(screen.getByLabelText("Ссылка")).toHaveValue("http://a.example");
});

test("модель из списка: окно подставляется; занятое имя получает номер", async () => {
  const { deps, user } = setup([MINE]);
  await user.click(await screen.findByRole("button", { name: "Добавить модель" }));
  expect(await screen.findByText(/Моделей у шлюза: 2/)).toBeVisible();
  await user.type(screen.getByLabelText("Модель"), "vendor/new");
  expect(screen.getByLabelText("Окно, токенов")).toHaveValue("32768");
  expect(screen.getByText(/Окно этой модели неизвестно/)).toBeVisible();
  await user.clear(screen.getByLabelText("Модель"));
  await user.type(screen.getByLabelText("Модель"), "vendor/gpt");
  expect(screen.getByLabelText("Окно, токенов")).toHaveValue("128000");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(deps.addGatewayModel).toHaveBeenCalledWith("g1", {
    name: "gpt-2",
    model: "vendor/gpt",
    context_length: 128_000,
  });
  expect(await screen.findByRole("group", { name: "gpt-2" })).toHaveTextContent("vendor/gpt");
});

test("списка нет: имя и окно вписываются вручную", async () => {
  const { deps, user } = setup([MINE], { catalog: { listed: false, data: [] } });
  await user.click(await screen.findByRole("button", { name: "Добавить модель" }));
  expect(await screen.findByText(/не отдаёт список моделей/)).toBeVisible();
  await user.type(screen.getByLabelText("Модель"), "vendor/claude:beta");
  const context = screen.getByLabelText("Окно, токенов");
  await user.clear(context);
  await user.type(context, "100");
  expect(screen.getByRole("button", { name: "Добавить" })).toBeDisabled();
  await user.clear(context);
  await user.type(context, "200 000");
  await user.click(screen.getByRole("button", { name: "Добавить" }));
  expect(deps.addGatewayModel).toHaveBeenCalledWith("g1", {
    name: "claude-beta",
    model: "vendor/claude:beta",
    context_length: 200_000,
  });
});

test("проверка: ответ, подмена модели и ошибка", async () => {
  const { deps, user } = setup([{ ...MINE, models: [CLAUDE] }]);
  const row = await screen.findByRole("group", { name: "claude" });
  const check = within(row).getByRole("button", { name: "Проверить claude" });
  expect(deps.checkGatewayModel).not.toHaveBeenCalled();
  await user.click(check);
  expect(await within(row).findByText(/Отвечает.*«ок»/)).toBeVisible();
  expect(row).not.toHaveTextContent("назвал");
  deps.checkGatewayModel.mockResolvedValueOnce({ reply: "", model: "cheap" });
  await user.click(check);
  expect(await within(row).findByText(/шлюз назвал её cheap/)).toBeVisible();
  deps.checkGatewayModel.mockRejectedValueOnce(new ApiError("Не хватает средств", 402));
  await user.click(check);
  expect(await within(row).findByText("Не хватает средств")).toBeVisible();
});

test("правка без ключа его не трогает; удаление — после подтверждения", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const { deps, user } = setup([{ ...MINE, models: [CLAUDE] }]);
  await user.click(await screen.findByRole("button", { name: "Изменить шлюз Мой" }));
  await user.type(screen.getByLabelText("Название"), "!");
  await user.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(deps.updateGateway).toHaveBeenCalledWith("g1", { name: "Мой!", url: MINE.url });
  const remove = await screen.findByRole("button", { name: "Убрать шлюз Мой!" });
  await user.click(remove);
  expect(deps.deleteGateway).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  await user.click(remove);
  await waitFor(() => {
    expect(screen.queryByRole("heading", { name: "Мой!" })).toBeNull();
  });
});

test("нет ключа у ai_gateway — предупреждение, но только если шлюзы есть", async () => {
  const { user } = setup([], { config: { ...CONFIG, auth_required: false } });
  await screen.findByRole("button", { name: "Добавить шлюз" });
  expect(screen.queryByText(/каждый в вашей сети/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Добавить шлюз" }));
  expect(screen.getByText(/каждый в вашей сети/)).toBeVisible();
});

const CLOUDS: ReadonlySet<string> = new Set(["mine", "router"]);
const GATEWAYS: ReadonlyMap<string, string> = new Map([["mine", "Мой"]]);

function Label({ name }: { name: string }) {
  return <p>{useModelLabel()(name)}</p>;
}

test("подписи и предупреждения называют шлюз, а не OpenRouter", () => {
  const models: UiModel[] = [
    { id: "mine", kind: "chat", context_length: 200_000, cloud: true, provider: "Мой" },
  ];
  render(
    <CloudNames.Provider value={CLOUDS}>
      <GatewayNames.Provider value={GATEWAYS}>
        {["mine", "router", "gemma"].map((name) => (
          <Label key={name} name={name} />
        ))}
        <CloudNotice model="mine" />
        <ConfigBlock models={models} authRequired />
      </GatewayNames.Provider>
    </CloudNames.Provider>,
  );
  expect(screen.getByText("router · облако")).toBeVisible();
  expect(screen.getByText("gemma")).toBeVisible();
  expect(screen.getByText(/уйдут владельцу «Мой»/)).toBeVisible();
  expect(screen.getByRole("option", { name: "mine · Мой" })).toBeInTheDocument();
  expect(screen.getByText(/уходит владельцу «Мой»/)).toBeVisible();
  expect(document.body).not.toHaveTextContent("OpenRouter");
});

test("ответ сервера проверяется", () => {
  expect(() => parseGateway({ id: "g", name: "x" })).toThrow("Некорректный ответ");
  expect(parseGateway({ ...MINE, models: [CLAUDE] }).models).toEqual([CLAUDE]);
});
