import { useState } from "react";
import type * as agentsApi from "../api/agents";
import type { UiConfig } from "../api/types";
import { ArchiveGuide } from "./ArchiveGuide";
import { ModelsGuide } from "./ModelsGuide";

const PARTS = [
  { id: "models", label: "Модели для OpenCode" },
  { id: "archive", label: "Архив для агентов" },
] as const;

interface Props {
  config: UiConfig;
  /** Подмена API в тестах. */
  deps?: Partial<typeof agentsApi>;
}

/** Подключение ИИ-агентов: к моделям шлюза (этап 10) и к архиву (этап 15). */
export function ConnectScreen({ config, deps }: Props) {
  const [part, setPart] = useState<(typeof PARTS)[number]["id"]>("models");
  return (
    <article className="connect">
      <div className="connect-parts" role="group" aria-label="Что подключить">
        {PARTS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            className={part === id ? "" : "button-secondary"}
            aria-pressed={part === id}
            onClick={() => {
              setPart(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {part === "models" ? (
        <ModelsGuide config={config} />
      ) : (
        <ArchiveGuide
          authRequired={config.auth_required}
          webSearch={config.web_search === true}
          {...(deps !== undefined && { deps })}
        />
      )}
    </article>
  );
}
