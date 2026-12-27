import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import type { UiConfig, UiModel } from "../api/types";
import { ConnectScreen } from "./ConnectScreen";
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

const config = (patch: Partial<UiConfig> = {}): UiConfig => ({
  max_upload_mb: 200,
  max_document_mb: 5,
  auth_required: false,
  default_transcription: "whisper",
  default_diarization: null,
  models: [{ id: "whisper", kind: "transcription" }, ...MODELS],
  languages: [],
  ...patch,
});

test("ключ шлюза в файл не попадает — берётся из переменной окружения", () => {
  window.localStorage.setItem("aigw.apiKey", "secret-key");
  render(<ConnectScreen config={config({ auth_required: true })} />);
  expect(document.querySelector(".connect-config")?.textContent).toContain(
    '"apiKey": "{env:AIGW_API_KEY}"',
  );
  expect(screen.getByText(/export AIGW_API_KEY/)).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("secret-key");
  window.localStorage.clear();
});

test("без ключа про переменную в шаге с файлом не пишем; whisper в файл не попадает", () => {
  render(<ConnectScreen config={config()} />);
  expect(screen.queryByText(/export AIGW_API_KEY/)).not.toBeInTheDocument();
  expect(document.querySelector(".connect-config")?.textContent).not.toContain("whisper");
  // тесты открыты с localhost: с другого компьютера такой адрес не сработает
  expect(screen.getByText(/работает только на этом компьютере/)).toBeInTheDocument();
});

test("по умолчанию — самое большое окно; о маленьком предупреждаем", async () => {
  const user = userEvent.setup();
  render(<ConnectScreen config={config()} />);
  expect(screen.getByLabelText("Основная модель")).toHaveValue("long");
  expect(screen.queryByText(/Окно этой модели/)).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText("Основная модель"), "small");
  expect(screen.getByText(/Окно этой модели — 16k, а агенту нужно от 64k/)).toBeInTheDocument();
  expect(document.querySelector(".connect-config")?.textContent).toContain('"model": "aigw/small"');
});

test("нет чат-моделей — ведём на вкладку «Модели»", () => {
  render(<ConnectScreen config={config({ models: [] })} />);
  expect(screen.getByText(/В шлюзе нет чат-моделей/)).toBeInTheDocument();
  expect(document.querySelector(".connect-config")).toBeNull();
});
