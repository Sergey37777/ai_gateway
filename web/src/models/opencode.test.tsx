import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { UiModel } from "../api/types";
import { ConnectAgent } from "./ConnectAgent";
import { agentModel, opencodeConfig } from "./opencode";

const MODELS: UiModel[] = [
  { id: "small", kind: "chat", context_length: 16384 },
  { id: "long", kind: "chat", context_length: 65536 },
];

test("конфиг: адрес, все модели с окнами, основная модель", () => {
  const config: unknown = JSON.parse(opencodeConfig(MODELS, "long", "http://h:8000", false));
  expect(config).toMatchObject({
    model: "aigw/long",
    small_model: "aigw/long",
    provider: {
      aigw: {
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: "http://h:8000/v1", apiKey: "local" },
        models: {
          small: { tool_call: true, limit: { context: 16384, output: 4096 } },
          long: { tool_call: true, limit: { context: 65536, output: 8192 } },
        },
      },
    },
  });
  expect(agentModel(MODELS)).toBe("long");
  expect(agentModel([])).toBe("");
});

test("ключ шлюза в конфиг не попадает — только заглушка", () => {
  window.localStorage.setItem("aigw.apiKey", "secret-key");
  render(<ConnectAgent models={MODELS} authRequired />);
  expect(document.body.textContent).toContain("ВСТАВЬТЕ_КЛЮЧ_ШЛЮЗА");
  expect(document.body.textContent).not.toContain("secret-key");
  window.localStorage.clear();
});

test("по умолчанию — самое большое окно; о маленьком предупреждаем", async () => {
  const user = userEvent.setup();
  render(<ConnectAgent models={MODELS} authRequired={false} />);
  await user.click(screen.getByText("Подключить OpenCode"));
  expect(screen.getByLabelText("Основная модель")).toHaveValue("long");
  expect(screen.queryByText(/Агенту нужно от 64k/)).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Основная модель"), "small");
  expect(screen.getByText(/Окно этой модели — 16k\. Агенту нужно от 64k/)).toBeInTheDocument();
  expect(document.querySelector("pre")?.textContent).toContain('"model": "aigw/small"');
});
