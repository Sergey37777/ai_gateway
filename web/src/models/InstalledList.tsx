import type { UiModel } from "../api/types";
import type { InstallStage, InstalledModel, ModelInstall, ModelList } from "../api/models";
import { formatGb, formatTokens } from "./fit";

interface Props {
  list: ModelList;
  /** Чат-модели из `models.yaml`: показываются, но не меняются. */
  fixed: UiModel[];
  onContext: (name: string, tokens: number) => void;
  onCheck: (name: string) => void;
  onDelete: (name: string) => void;
  /** Модель Ollama, которой нет в шлюзе, — открыть форму добавления. */
  onAdopt: (source: string) => void;
}

const STAGE: Record<InstallStage, string> = {
  queued: "Ждёт очереди",
  preparing: "Читаем описание",
  downloading: "Скачивается",
  creating: "Настраивается окно",
  checking: "Проверяется на видеокарте",
  failed: "Не установилась",
};
const CONTEXTS = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];
const MIB = 1024 * 1024;

function contextOptions(model: InstalledModel): number[] {
  const limit = model.max_context_length ?? 131072;
  const options = [...CONTEXTS.filter((c) => c < limit), limit, model.context_length];
  return [...new Set(options)].toSorted((a, b) => a - b);
}

function checkText(model: InstalledModel): { text: string; bad: boolean } {
  if (model.checking) return { text: "Проверяется…", bad: false };
  const { check } = model;
  if (check === null) return { text: "Ещё не проверена", bad: false };
  if (check.error !== null) return { text: `Не запустилась: ${check.error}`, bad: true };
  const parts = [
    check.vram_mb === null ? null : `${formatGb(check.vram_mb * MIB)} видеопамяти`,
    check.tokens_per_second === null
      ? null
      : `${String(Math.round(check.tokens_per_second))} токенов/с`,
    model.partly_in_ram ? "часть модели в RAM — уменьшите окно" : null,
  ].filter((part) => part !== null);
  return { text: parts.join(" · "), bad: model.partly_in_ram };
}

function Install({
  install,
  onDelete,
}: {
  install: ModelInstall;
  onDelete: (name: string) => void;
}) {
  const failed = install.stage === "failed";
  const share = install.total > 0 ? Math.min(install.completed / install.total, 1) : 0;
  const downloading = install.stage === "downloading";
  return (
    <li className="installed">
      <div className="installed-main">
        <span className="installed-name">{install.name}</span>
        <span className={failed ? "small install-bad" : "small muted"}>
          {failed ? `${STAGE.failed}: ${install.error ?? ""}` : STAGE[install.stage]}
          {downloading &&
            ` — ${formatGb(install.completed)} из ${formatGb(install.total)}, ${String(Math.floor(share * 100))}%`}
        </span>
        {downloading && (
          <progress
            className="installed-progress"
            aria-label={`Загрузка ${install.name}`}
            max={1}
            value={share}
          />
        )}
      </div>
      <button
        type="button"
        className="button-secondary"
        onClick={() => {
          onDelete(install.name);
        }}
      >
        {failed ? "Убрать" : "Отменить"}
      </button>
    </li>
  );
}

/** Модели, которыми можно пользоваться, и ход установок. */
export function InstalledList({ list, fixed, onContext, onCheck, onDelete, onAdopt }: Props) {
  return (
    <ul className="installed-list">
      {list.installs.map((install) => (
        <Install key={`install-${install.name}`} install={install} onDelete={onDelete} />
      ))}
      {list.data.map((model) => {
        // установка ещё показывает эту модель своей строкой
        if (list.installs.some((i) => i.name === model.name)) return null;
        const { text, bad } = checkText(model);
        return (
          <li key={model.name} className="installed">
            <div className="installed-main">
              <span className="installed-name">{model.name}</span>
              <span className={bad ? "small install-bad" : "small muted"}>{text}</span>
            </div>
            <label className="installed-context">
              <span className="visually-hidden">{`Окно ${model.name}`}</span>
              <select
                value={model.context_length}
                disabled={model.checking}
                onChange={(event) => {
                  onContext(model.name, Number(event.target.value));
                }}
              >
                {contextOptions(model).map((count) => (
                  <option key={count} value={count}>{`окно ${formatTokens(count)}`}</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="button-secondary"
              disabled={model.checking}
              aria-label={`Проверить ${model.name}`}
              onClick={() => {
                onCheck(model.name);
              }}
            >
              Проверить
            </button>
            <button
              type="button"
              className="button-secondary button-quiet-danger"
              disabled={model.checking}
              aria-label={`Удалить ${model.name}`}
              onClick={() => {
                onDelete(model.name);
              }}
            >
              Удалить
            </button>
          </li>
        );
      })}
      {fixed.map((model) => (
        <li key={model.id} className="installed">
          <div className="installed-main">
            <span className="installed-name">{model.id}</span>
            <span className="small muted">
              {`${model.context_length === undefined ? "" : `окно ${formatTokens(model.context_length)} · `}задана в models.yaml`}
            </span>
          </div>
        </li>
      ))}
      {list.ollama.map((model) => (
        <li key={model.source} className="installed">
          <div className="installed-main">
            <span className="installed-name">{model.source}</span>
            <span className="small muted">
              {`${formatGb(model.size)} · есть в Ollama, в шлюз не добавлена`}
            </span>
          </div>
          <button
            type="button"
            className="button-secondary"
            aria-label={`Добавить ${model.source}`}
            onClick={() => {
              onAdopt(model.source);
            }}
          >
            Добавить
          </button>
        </li>
      ))}
    </ul>
  );
}
