import { useState } from "react";
import type * as agentsApi from "../api/agents";
import type { UiConfig } from "../api/types";
import { Segments } from "../components/Segments";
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
      <Segments label="Что подключить" options={PARTS} value={part} onChange={setPart} />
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
