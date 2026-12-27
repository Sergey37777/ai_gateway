import { useState } from "react";
import type { UiModel } from "../api/types";
import { useModelLabel } from "../cloud/label";
import { CopyButton } from "../components/CopyButton";
import { formatTokens } from "../models/fit";
import { AGENT_CONTEXT, agentModel, opencodeConfig } from "./opencode";

interface Props {
  models: UiModel[];
  authRequired: boolean;
}

/** Готовый конфиг OpenCode: адрес шлюза, модели и их окна. */
export function ConfigBlock({ models, authRequired }: Props) {
  const modelLabel = useModelLabel();
  const [picked, setPicked] = useState<string | null>(null);
  const model =
    models.find((m) => m.id === picked) ?? models.find((m) => m.id === agentModel(models));
  if (model === undefined) {
    return (
      <p>
        {"В шлюзе нет чат-моделей. Установите модель на вкладке "}
        <a href="#models">«Модели»</a>, и здесь появится готовый файл.
      </p>
    );
  }
  const config = opencodeConfig(models, model.id, window.location.origin, authRequired);
  const context = model.context_length ?? 0;
  return (
    <>
      <div className="connect-pick">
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
                {modelLabel(m.id, m.cloud === true)}
              </option>
            ))}
          </select>
        </div>
        <CopyButton text={config} label="Копировать файл" />
      </div>
      {context < AGENT_CONTEXT && (
        <p className="install-bad">
          {`Окно этой модели — ${formatTokens(context)}, а агенту нужно от ${formatTokens(AGENT_CONTEXT)}. Вернитесь к шагу 1.`}
        </p>
      )}
      {model.provider !== undefined && (
        <p className="install-bad">
          {`Это модель стороннего шлюза: код из запросов уходит владельцу «${model.provider}», а расход здесь не отслеживается.`}
        </p>
      )}
      {model.cloud === true && model.provider === undefined && (
        <p className="install-bad">
          Это облачная модель: код из запросов уходит в интернет, а длинная задача агента может
          стоить несколько долларов. Предел трат — на вкладке «Модели».
        </p>
      )}
      <pre className="connect-code connect-config">{config}</pre>
    </>
  );
}
