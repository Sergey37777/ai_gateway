import type { ReasoningEffort, UiModel } from "../api/types";
import { effortFor, effortsOf } from "./effort";
import { parseMaxTokens, parseTemperature, type SettingsDraft } from "./settings";

interface Props {
  value: SettingsDraft;
  /** Модель диалога: от неё зависят уровни рассуждений. */
  model: UiModel | undefined;
  onChange: (value: SettingsDraft) => void;
}

export function ChatSettings({ value, model, onChange }: Props) {
  const efforts = effortsOf(model);
  const byDefault = model?.default_effort;
  // показано то, что уйдёт: выбранное для другой модели этой может не подходить
  const effort: ReasoningEffort | "" =
    value.reasoningEffort === "" ? "" : (effortFor(model, value.reasoningEffort) ?? "");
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
          {efforts.length > 0 && (
            <div className="field">
              <label htmlFor="chat-reasoning">Рассуждения</label>
              <select
                id="chat-reasoning"
                value={effort}
                onChange={(event) => {
                  const picked = efforts.find((e) => e === event.target.value) ?? "";
                  onChange({ ...value, reasoningEffort: picked });
                }}
              >
                <option value="">
                  {byDefault === undefined ? "по умолчанию" : `по умолчанию (${byDefault})`}
                </option>
                {efforts.map((e) => (
                  <option key={e} value={e}>
                    {e === "none" ? "выключить (none)" : e}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>
    </details>
  );
}
