import type { UiModel } from "../api/types";
import { EffortField } from "./EffortField";
import { parseMaxTokens, parseTemperature, type SettingsDraft } from "./settings";

interface Props {
  value: SettingsDraft;
  /** Модель диалога: от неё зависят уровни рассуждений. */
  model: UiModel | undefined;
  onChange: (value: SettingsDraft) => void;
}

export function ChatSettings({ value, model, onChange }: Props) {
  const temperatureInvalid =
    value.temperature.trim() !== "" && parseTemperature(value.temperature) === null;
  const maxTokensInvalid =
    value.maxTokens.trim() !== "" && parseMaxTokens(value.maxTokens) === null;
  return (
    <details className="chat-settings">
      <summary>Настройки</summary>
      <div className="stack">
        <div className="field">
          <label htmlFor="chat-system">Системный промпт</label>
          <textarea
            id="chat-system"
            rows={3}
            value={value.systemPrompt}
            onChange={(event) => {
              onChange({ ...value, systemPrompt: event.target.value });
            }}
          />
        </div>
        <div className="row">
          <div className="field">
            <label htmlFor="chat-temperature">Температура</label>
            <input
              id="chat-temperature"
              inputMode="decimal"
              placeholder="0–2, по умолчанию"
              aria-invalid={temperatureInvalid}
              value={value.temperature}
              onChange={(event) => {
                onChange({ ...value, temperature: event.target.value });
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="chat-max-tokens">Макс. токенов</label>
            <input
              id="chat-max-tokens"
              inputMode="numeric"
              placeholder="по умолчанию"
              aria-invalid={maxTokensInvalid}
              value={value.maxTokens}
              onChange={(event) => {
                onChange({ ...value, maxTokens: event.target.value });
              }}
            />
          </div>
          <EffortField
            className="field"
            model={model}
            value={value.reasoningEffort === "" ? null : value.reasoningEffort}
            onChange={(effort) => {
              onChange({ ...value, reasoningEffort: effort ?? "" });
            }}
          />
        </div>
      </div>
    </details>
  );
}
