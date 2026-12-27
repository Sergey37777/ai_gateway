import { useCallback, useEffect, useState } from "react";
import { userMessage } from "../api/errors";
import * as gatewaysApi from "../api/gateways";
import type { Gateway } from "../api/gateways";
import type { UiConfig } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { GatewayCard } from "./GatewayCard";
import { GatewayForm } from "./GatewayForm";

interface Props {
  config: UiConfig;
  /** Набор чат-моделей изменился — перечитать `/ui/config`. */
  onModelsChange: () => void;
  /** Подмена API в тестах. */
  deps?: Partial<typeof gatewaysApi>;
}

/** Сторонние OpenAI-совместимые шлюзы: ссылка, ключ и модели; траты не учитываются (этап 14). */
export function GatewaysSection({ config, onModelsChange, deps }: Props) {
  const [api] = useState(() => ({ ...gatewaysApi, ...deps }));
  const [gateways, setGateways] = useState<Gateway[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      api.getGateways().then(setGateways, (e: unknown) => {
        setError(userMessage(e));
      }),
    [api],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  /** Действие с блокировкой кнопок; возвращает, удалось ли оно. */
  const act = async (work: Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work;
      await reload();
      onModelsChange();
      return true;
    } catch (e) {
      setError(userMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const taken = new Set([
    ...config.models.map((m) => m.id),
    ...(gateways ?? []).flatMap((gateway) => gateway.models.map((m) => m.name)),
  ]);

  return (
    <section aria-labelledby="models-gateways" className="stack cloud">
      <h3 id="models-gateways">Другие шлюзы</h3>
      {error !== null && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            setError(null);
            void reload();
          }}
        />
      )}
      <p className="muted">
        Модели стороннего шлюза по ссылке и ключу. Запросы уходят его владельцу; расход здесь не
        отслеживается, смотрите его на сайте шлюза.
      </p>
      {gateways !== null && !config.auth_required && (adding || gateways.length > 0) && (
        <p className="install-bad">
          У самого ai_gateway нет ключа: этими моделями сможет пользоваться каждый в вашей сети.
          Задайте AIGW_API_KEY в его настройках.
        </p>
      )}
      {gateways?.map((gateway) => (
        <GatewayCard
          key={gateway.id}
          gateway={gateway}
          taken={taken}
          busy={busy}
          api={api}
          onUpdate={(input) => act(api.updateGateway(gateway.id, input))}
          onDelete={() => {
            void act(api.deleteGateway(gateway.id));
          }}
          onAddModel={(model) => act(api.addGatewayModel(gateway.id, model))}
          onDeleteModel={(name) => {
            void act(api.deleteGatewayModel(name));
          }}
        />
      ))}
      {adding && (
        <GatewayForm
          busy={busy}
          onSubmit={(input) => {
            void act(api.createGateway(input)).then((done) => {
              if (done) setAdding(false);
            });
          }}
          onCancel={() => {
            setAdding(false);
          }}
        />
      )}
      {gateways !== null && !adding && (
        <div>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setAdding(true);
            }}
          >
            Добавить шлюз
          </button>
        </div>
      )}
    </section>
  );
}
