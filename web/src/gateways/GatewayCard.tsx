import { useState } from "react";
import { userMessage } from "../api/errors";
import type {
  checkGatewayModel,
  Gateway,
  GatewayInput,
  GatewayModel,
  getGatewayCatalog,
} from "../api/gateways";
import { formatCount } from "../models/fit";
import { AddModel } from "./AddModel";
import { GatewayForm } from "./GatewayForm";

interface Props {
  gateway: Gateway;
  taken: ReadonlySet<string>;
  busy: boolean;
  api: {
    getGatewayCatalog: typeof getGatewayCatalog;
    checkGatewayModel: typeof checkGatewayModel;
  };
  /** Действия возвращают, удалось ли: форма закрывается только после успеха. */
  onUpdate: (input: GatewayInput) => Promise<boolean>;
  onDelete: () => void;
  onAddModel: (model: GatewayModel) => Promise<boolean>;
  onDeleteModel: (name: string) => void;
}

type Open = "edit" | "add" | null;

/** Один сторонний шлюз: адрес, ключ и его модели. */
export function GatewayCard({
  gateway,
  taken,
  busy,
  api,
  onUpdate,
  onDelete,
  onAddModel,
  onDeleteModel,
}: Props) {
  const [open, setOpen] = useState<Open>(null);
  const close = (done: boolean) => {
    if (done) setOpen(null);
  };
  const key =
    gateway.key_hint === null
      ? "без ключа"
      : gateway.key_hint === ""
        ? "ключ сохранён"
        : `ключ …${gateway.key_hint}`;
  return (
    <section className="stack" aria-label={`Шлюз ${gateway.name}`}>
      {open === "edit" ? (
        <GatewayForm
          gateway={gateway}
          busy={busy}
          onSubmit={(input) => {
            void onUpdate(input).then(close);
          }}
          onCancel={() => {
            setOpen(null);
          }}
        />
      ) : (
        <div className="installed-list">
          <div className="installed">
            <div className="installed-main">
              <h4 className="installed-name gateway-name">{gateway.name}</h4>
              <span className="small muted gateway-url">{`${gateway.url} · ${key}`}</span>
            </div>
            <button
              type="button"
              className="button-secondary"
              aria-label={`Изменить шлюз ${gateway.name}`}
              disabled={busy}
              onClick={() => {
                setOpen("edit");
              }}
            >
              Изменить
            </button>
            <button
              type="button"
              className="button-secondary button-quiet-danger"
              aria-label={`Убрать шлюз ${gateway.name}`}
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    `Убрать шлюз «${gateway.name}», его ключ и модели? Диалоги останутся.`,
                  )
                ) {
                  onDelete();
                }
              }}
            >
              Убрать
            </button>
          </div>
          {gateway.models.map((model) => (
            <ModelRow
              key={model.name}
              model={model}
              busy={busy}
              check={api.checkGatewayModel}
              onDelete={() => {
                onDeleteModel(model.name);
              }}
            />
          ))}
          <div className="installed">
            {open === "add" ? (
              <AddModel
                gatewayId={gateway.id}
                taken={taken}
                busy={busy}
                loadCatalog={api.getGatewayCatalog}
                onAdd={(model) => {
                  void onAddModel(model).then(close);
                }}
                onCancel={() => {
                  setOpen(null);
                }}
              />
            ) : (
              <button
                type="button"
                className="button-secondary"
                disabled={busy}
                onClick={() => {
                  setOpen("add");
                }}
              >
                Добавить модель
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

interface RowProps {
  model: GatewayModel;
  busy: boolean;
  check: typeof checkGatewayModel;
  onDelete: () => void;
}

type Outcome = { ok: boolean; text: string } | "running" | null;

function ModelRow({ model, busy, check, onDelete }: RowProps) {
  const [outcome, setOutcome] = useState<Outcome>(null);
  const run = () => {
    setOutcome("running");
    const started = performance.now();
    check(model.name).then(
      ({ reply, model: answered }) => {
        const seconds = ((performance.now() - started) / 1000).toLocaleString("ru-RU", {
          maximumFractionDigits: 1,
        });
        const text = [
          `Отвечает, ${seconds} с`,
          reply === "" ? null : `«${reply}»`,
          answered === null || answered === model.model ? null : `шлюз назвал её ${answered}`,
        ];
        setOutcome({ ok: true, text: text.filter((part) => part !== null).join(" · ") });
      },
      (e: unknown) => {
        setOutcome({ ok: false, text: userMessage(e) });
      },
    );
  };
  return (
    <div className="installed" role="group" aria-label={model.name}>
      <div className="installed-main">
        <span className="installed-name">{model.name}</span>
        <span className="small muted">
          {`${model.model === model.name ? "" : `${model.model} · `}окно ${formatCount(model.context_length)}`}
        </span>
        <span
          className={
            typeof outcome === "object" && outcome?.ok === false ? "install-bad" : "small muted"
          }
          aria-live="polite"
        >
          {outcome === "running" ? "Спрашиваю модель…" : outcome?.text}
        </span>
      </div>
      <button
        type="button"
        className="button-secondary"
        aria-label={`Проверить ${model.name}`}
        title="Один короткий запрос к модели"
        disabled={busy || outcome === "running"}
        onClick={run}
      >
        Проверить
      </button>
      <button
        type="button"
        className="button-secondary button-quiet-danger"
        aria-label={`Убрать ${model.name}`}
        disabled={busy}
        onClick={onDelete}
      >
        Убрать
      </button>
    </div>
  );
}
