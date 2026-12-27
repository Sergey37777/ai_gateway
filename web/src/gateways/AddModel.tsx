import { useEffect, useId, useState } from "react";
import { userMessage } from "../api/errors";
import type { GatewayCatalog, GatewayModel, getGatewayCatalog } from "../api/gateways";
import { cloudName } from "../cloud/offers";

interface Props {
  gatewayId: string;
  /** Занятые имена моделей. */
  taken: ReadonlySet<string>;
  busy: boolean;
  loadCatalog: typeof getGatewayCatalog;
  onAdd: (model: GatewayModel) => void;
  onCancel: () => void;
}

const DEFAULT_CONTEXT = 32_768;
const MIN_CONTEXT = 2048;

/** Модель из списка шлюза или имя, вписанное вручную. */
export function AddModel({ gatewayId, taken, busy, loadCatalog, onAdd, onCancel }: Props) {
  const id = useId();
  const [catalog, setCatalog] = useState<GatewayCatalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState("");
  // null — окно не вводили: берётся из списка
  const [typed, setTyped] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    loadCatalog(gatewayId).then(
      (found) => {
        if (active) setCatalog(found);
      },
      (e: unknown) => {
        if (active) setError(userMessage(e));
      },
    );
    return () => {
      active = false;
    };
  }, [gatewayId, loadCatalog]);

  const chosen = model.trim();
  const known = catalog?.data.find((item) => item.id === chosen)?.context_length ?? null;
  const context = typed ?? String(known ?? DEFAULT_CONTEXT);
  const size = Number(context.replaceAll(/\s/g, ""));
  const valid = Number.isInteger(size) && size >= MIN_CONTEXT;
  const count = catalog?.data.length ?? 0;

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd({ name: cloudName(chosen, taken), model: chosen, context_length: size });
      }}
    >
      <div className="connect-pick">
        <div className="field cloud-key">
          <label htmlFor={`${id}-model`}>Модель</label>
          <input
            id={`${id}-model`}
            list={`${id}-models`}
            autoComplete="off"
            maxLength={200}
            placeholder="Имя, как у шлюза"
            value={model}
            onChange={(event) => {
              setModel(event.target.value);
            }}
          />
          <datalist id={`${id}-models`}>
            {catalog?.data.map((item) => (
              <option key={item.id} value={item.id} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <label htmlFor={`${id}-context`}>Окно, токенов</label>
          <input
            id={`${id}-context`}
            inputMode="numeric"
            value={context}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </div>
        <button type="submit" disabled={busy || chosen === "" || !valid}>
          Добавить
        </button>
        <button type="button" className="button-secondary" onClick={onCancel}>
          Отмена
        </button>
      </div>
      <p className="install-note" aria-live="polite">
        {error !== null
          ? `${error}. Имя модели можно вписать вручную.`
          : catalog === null
            ? "Спрашиваю у шлюза список моделей…"
            : count > 0
              ? `Моделей у шлюза: ${String(count)}. Начните вводить имя и выберите из подсказок.`
              : "Шлюз не отдаёт список моделей: впишите имя из его документации."}
        {chosen !== "" && known === null && typed === null
          ? " Окно этой модели неизвестно: уточните его или оставьте осторожное значение."
          : ""}
      </p>
    </form>
  );
}
