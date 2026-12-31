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

/** Строка `variants` из конфига для модели с такими уровнями; нет — `undefined`. */
function variantsText(efforts?: UiModel["efforts"]): string | undefined {
  const model: UiModel = { id: "m", kind: "chat", ...(efforts !== undefined && { efforts }) };
  const text = opencodeConfig([model], "m", "http://h", false).replaceAll(/\s/g, "");
  return /"variants":(\{.*?\}\})/.exec(text)?.[1];
}

test("уровни рассуждений — варианты модели", () => {
  expect(variantsText(["low", "max"])).toBe(
    '{"low":{"reasoningEffort":"low"},"max":{"reasoningEffort":"max"}}',
  );
  // gemma4: только выключить и включить
  expect(variantsText(["none", "medium"])).toBe(
    '{"off":{"reasoningEffort":"none"},"on":{"reasoningEffort":"medium"}}',
  );
  // уровни неизвестны — общий список, как в чате
  expect(variantsText()).toBe(
    '{"none":{"reasoningEffort":"none"},"low":{"reasoningEffort":"low"},"medium":{"reasoningEffort":"medium"},"high":{"reasoningEffort":"high"}}',
  );
  // выбирать нечего
  expect(variantsText([])).toBeUndefined();
  expect(variantsText(["none"])).toBeUndefined();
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

test("Ollama не назвала уровни — просим запустить её до копирования", () => {
  const cloud: UiModel = { id: "opus", kind: "chat", cloud: true };
  const { unmount } = render(<ConnectScreen config={config({ models: [...MODELS, cloud] })} />);
  // у облачной модели уровни сообщает не Ollama
  expect(screen.getByText(/Ollama не сообщила уровни/)).toHaveTextContent("для small, long.");
  unmount();
  const known: UiModel = { id: "gemma", kind: "chat", efforts: ["none", "medium"] };
  render(<ConnectScreen config={config({ models: [known, cloud] })} />);
  expect(screen.queryByText(/Ollama не сообщила уровни/)).not.toBeInTheDocument();
});

test("нет чат-моделей — ведём на вкладку «Модели»", () => {
  render(<ConnectScreen config={config({ models: [] })} />);
  expect(screen.getByText(/В шлюзе нет чат-моделей/)).toBeInTheDocument();
  expect(document.querySelector(".connect-config")).toBeNull();
});
