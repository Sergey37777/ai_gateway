import { useState } from "react";
import type { UiModel } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { formatTokens } from "./fit";
import { AGENT_CONTEXT, agentModel, opencodeConfig } from "./opencode";

interface Props {
  models: UiModel[];
  authRequired: boolean;
}

/** Готовый конфиг OpenCode: адрес шлюза, модели и их окна. */
export function ConnectAgent({ models, authRequired }: Props) {
  const [picked, setPicked] = useState<string | null>(null);
  const model =
    models.find((m) => m.id === picked) ?? models.find((m) => m.id === agentModel(models));
  if (model === undefined) return null;
  const config = opencodeConfig(models, model.id, window.location.origin, authRequired);
  const context = model.context_length ?? 0;
  return (
    <details className="sheet connect">
      <summary>Подключить OpenCode</summary>
      <p className="install-note">
        {"Сохраните как "}
        <code>opencode.json</code>
        {" в папке проекта. Чтобы модели были во всех проектах, добавьте раздел "}
        <code>provider</code>
        {" в "}
        <code>~/.config/opencode/opencode.json</code>.
        {authRequired && " Вместо заглушки впишите ключ шлюза и не коммитьте файл с ним."}
      </p>
      <div className="row">
        <div className="field">
          <label htmlFor="connect-model">Основная модель</label>
          <select
            id="connect-model"
            value={model.id}
            onChange={(event) => {
              setPicked(event.target.value);
            }}
          >
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </select>
        </div>
        <CopyButton text={config} label="Копировать конфиг" />
      </div>
      {context < AGENT_CONTEXT && (
        <p className="install-note install-bad">
          {`Окно этой модели — ${formatTokens(context)}. Агенту нужно от ${formatTokens(AGENT_CONTEXT)}: установите ту же модель с большим окном, веса заново не скачиваются.`}
        </p>
      )}
      <pre className="connect-config">{config}</pre>
    </details>
  );
}
