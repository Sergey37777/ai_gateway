import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import type * as agentsApi from "../api/agents";
import type { Material } from "../api/agents";
import { AgentAccess } from "./AgentAccess";
import { ArchiveGuide } from "./ArchiveGuide";
import { AGENT_RULES } from "./KnowledgeStep";
import { MCP_CLIENTS } from "./mcpClients";

const URL = "http://gw:8000/mcp";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

/** Шлюз в памяти: отметки меняются так же, как на сервере. */
function fakeApi() {
  let materials: Material[] = [
    {
      kind: "transcription",
      id: "r1",
      title: "Планёрка",
      created_at: "2026-12-20",
      allowed: false,
    },
    { kind: "document", id: "d1", title: "План релиза", created_at: "2026-12-19", allowed: true },
    { kind: "document", id: "d2", title: "Черновик", created_at: "2026-12-18", allowed: false },
  ];
  const setAccess = vi.fn<typeof agentsApi.setAccess>((items, allowed) => {
    materials = materials.map((m) => (items.some(({ id }) => id === m.id) ? { ...m, allowed } : m));
    return Promise.resolve();
  });
  return { getMaterials: () => Promise.resolve(materials), setAccess };
}

test("настройки программ: адрес есть у всех, ключ — только ссылкой на переменную", () => {
  for (const client of MCP_CLIENTS) {
    expect(client.config(URL, false)).toContain(URL);
    expect(client.config(URL, false)).not.toContain("AIGW_API_KEY");
    expect(client.config(URL, true)).toContain("AIGW_API_KEY");
  }
  const text = (id: string) => MCP_CLIENTS.find((c) => c.id === id)?.config(URL, true) ?? "";
  expect(JSON.parse(text("opencode"))).toMatchObject({
    mcp: {
      ai_gateway: {
        type: "remote",
        url: URL,
        headers: { Authorization: "Bearer {env:AIGW_API_KEY}" },
      },
    },
  });
  expect(text("claude-code")).toBe(
    `claude mcp add --transport http --scope user ai_gateway ${URL} --header 'Authorization: Bearer \${AIGW_API_KEY}'`,
  );
  expect(text("codex")).toBe(
    `[mcp_servers.ai_gateway]\nurl = "${URL}"\nbearer_token_env_var = "AIGW_API_KEY"`,
  );
  expect(text("hermes")).toBe(
    `mcp_servers:\n  ai_gateway:\n    url: "${URL}"\n    headers:\n      Authorization: "Bearer \${AIGW_API_KEY}"`,
  );
  expect(MCP_CLIENTS.filter((c) => c.verified !== undefined).map((c) => c.name)).toEqual([
    "OpenCode",
    "Claude Code",
  ]);
});

test("материал открывается отметкой, показанные — кнопкой с подтверждением", async () => {
  const user = userEvent.setup();
  const api = fakeApi();
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<ArchiveGuide authRequired={false} webSearch={false} deps={api} />);
  expect(await screen.findByText("Агентам открыто: 1 из 3.")).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: /Планёрка/ }));
  expect(await screen.findByText("Агентам открыто: 2 из 3.")).toBeInTheDocument();

  await user.selectOptions(screen.getByLabelText("Показать"), "document");
  const list = screen.getByRole("list", { name: "Материалы архива" });
  expect(within(list).getAllByRole("checkbox")).toHaveLength(2);
  await user.type(screen.getByLabelText("Название"), "черн");
  await user.click(screen.getByRole("button", { name: "Открыть показанные (1)" }));
  expect(api.setAccess).toHaveBeenCalledTimes(1);
  confirm.mockReturnValue(true);
  await user.click(screen.getByRole("button", { name: "Открыть показанные (1)" }));
  expect(await screen.findByText("Агентам открыто: 3 из 3.")).toBeInTheDocument();

  await user.clear(screen.getByLabelText("Название"));
  await user.click(screen.getByRole("button", { name: "Закрыть показанные (2)" }));
  expect(await screen.findByText("Агентам открыто: 1 из 3.")).toBeInTheDocument();
});

test("отметка не сохранилась — возвращается, причина показана", async () => {
  const user = userEvent.setup();
  const api = fakeApi();
  api.setAccess.mockRejectedValueOnce(new Error("нет связи"));
  render(<ArchiveGuide authRequired={false} webSearch={false} deps={api} />);
  await user.click(await screen.findByRole("checkbox", { name: /Планёрка/ }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByRole("checkbox", { name: /Планёрка/ })).not.toBeChecked();
});

test("выбор программы: своя настройка, честная пометка о проверке, ключа в тексте нет", async () => {
  const user = userEvent.setup();
  window.localStorage.setItem("aigw.apiKey", "secret-key");
  render(<ArchiveGuide authRequired webSearch={false} deps={fakeApi()} />);
  expect(screen.getByText(/^Проверено с OpenCode 1\.19\.5 и 2\.6\.7/)).toBeInTheDocument();
  expect(screen.getByText(/export AIGW_API_KEY/)).toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Программа"), "Hermes");
  expect(document.querySelector(".connect-config")?.textContent).toContain("mcp_servers:");
  expect(screen.getByText(/с самой программой не проверялось/)).toBeInTheDocument();
  expect(screen.getByText(/\.hermes\/\.env/)).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("secret-key");
});

test("переключатель на материале: сбой возвращает отметку", async () => {
  const user = userEvent.setup();
  const api = fakeApi();
  render(<AgentAccess kind="document" id="d2" deps={api} />);
  const box = await screen.findByRole("checkbox", { name: "Доступно агентам" });
  expect(box).not.toBeChecked();
  await user.click(box);
  expect(box).toBeChecked();
  expect(api.setAccess).toHaveBeenCalledWith([{ kind: "document", id: "d2" }], true);
  api.setAccess.mockRejectedValueOnce(new Error("нет связи"));
  await user.click(box);
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  await waitFor(() => {
    expect(box).toBeChecked();
  });
});

test("незнакомый материал — переключателя нет", async () => {
  const getMaterials = vi.fn<typeof agentsApi.getMaterials>(fakeApi().getMaterials);
  render(<AgentAccess kind="document" id="нет" deps={{ getMaterials }} />);
  await waitFor(() => {
    expect(getMaterials).toHaveBeenCalled();
  });
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

test("база знаний: текст для агента копируется целиком, обещание о правах уточнено", async () => {
  const user = userEvent.setup();
  // без secure context копирование идёт через выделенное поле
  let copied = "";
  const exec = () => {
    copied = document.querySelector<HTMLTextAreaElement>("body > textarea")?.value ?? "";
    return true;
  };
  Object.defineProperty(document, "execCommand", { value: exec, configurable: true });
  render(<ArchiveGuide authRequired webSearch={false} deps={fakeApi()} />);
  const step = screen
    .getByRole("heading", { name: /Научите агента пользоваться базой знаний/ })
    .closest("li");
  if (step === null) throw new Error("шага нет");
  expect(within(step).getByText(/search_knowledge/)).toHaveTextContent("save_solution");
  await user.click(within(step).getByRole("button", { name: "Копировать текст" }));
  expect(copied).toBe(AGENT_RULES);
  expect(within(step).getByText(/Надёжнее попросить прямо/)).toBeInTheDocument();
  expect(AGENT_RULES.split("\n")).toHaveLength(6);
  expect(screen.getByText(/только предлагать страницы для базы знаний/)).toBeInTheDocument();
  expect(screen.queryByText(/открыт без ключа/)).not.toBeInTheDocument();
});

test("без ключа шлюза — предупреждение: предложить страницу может любой в сети", () => {
  render(<ArchiveGuide authRequired={false} webSearch={false} deps={fakeApi()} />);
  expect(screen.getByText(/открыт без ключа/)).toBeInTheDocument();
});
