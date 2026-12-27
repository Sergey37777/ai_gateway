import { useCallback, useEffect, useState } from "react";
import * as cloudApi from "../api/cloud";
import type { CloudOffer, CloudState } from "../api/cloud";
import { userMessage } from "../api/errors";
import type { UiConfig } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { formatCount } from "../models/fit";
import { cloudName, formatUsd, priceText, searchOffers } from "./offers";

interface Props {
  config: UiConfig;
  /** Набор чат-моделей изменился — перечитать `/ui/config`. */
  onModelsChange: () => void;
  /** Подмена API в тестах. */
  deps?: Partial<typeof cloudApi>;
}

const SHOWN = 10;

/** Облачные модели OpenRouter: ключ, предел трат, список и каталог с ценами. */
export function CloudSection({ config, onModelsChange, deps }: Props) {
  const api = { ...cloudApi, ...deps };
  const { getCloud, getCloudCatalog } = api;
  const [cloud, setCloud] = useState<CloudState | null>(null);
  const [offers, setOffers] = useState<CloudOffer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [limit, setLimit] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyFree, setOnlyFree] = useState(false);
  const [busy, setBusy] = useState(false);

  const fail = useCallback((e: unknown) => {
    setError(userMessage(e));
  }, []);

  const reload = useCallback(() => getCloud().then(setCloud, fail), [getCloud, fail]);
  const loadOffers = useCallback(
    () => getCloudCatalog().then(setOffers, fail),
    [getCloudCatalog, fail],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  const connected = cloud?.connected === true;
  useEffect(() => {
    if (connected) void loadOffers();
  }, [connected, loadOffers]);

  /** Действие с блокировкой кнопок; `models` — изменился набор моделей. */
  const act = (work: () => Promise<CloudState | void>, models: boolean) => {
    setBusy(true);
    setError(null);
    work()
      .then(async (next) => {
        if (next === undefined) await reload();
        else setCloud(next);
        if (models) onModelsChange();
      })
      .catch(fail)
      .finally(() => {
        setBusy(false);
      });
  };

  const taken = new Set([
    ...config.models.map((m) => m.id),
    ...(cloud?.models.map((m) => m.name) ?? []),
  ]);
  const found = searchOffers(offers ?? [], query, onlyFree);
  const limitValue = Number((limit ?? "").replace(",", "."));
  const limitValid = limit !== null && limit.trim() !== "" && limitValue >= 0;

  return (
    <section aria-labelledby="models-cloud" className="stack cloud">
      <h3 id="models-cloud">Облачные модели</h3>
      {error !== null && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            setError(null);
            void reload();
            if (connected) void loadOffers();
          }}
        />
      )}

      {cloud !== null && !cloud.connected && (
        <form
          className="sheet"
          onSubmit={(event) => {
            event.preventDefault();
            act(
              () =>
                api.setCloudKey(key).then((next) => {
                  setKey("");
                  return next;
                }),
              true,
            );
          }}
        >
          <p>
            {"Claude, GPT и сотни других моделей через "}
            <a href="https://openrouter.ai/" target="_blank" rel="noreferrer">
              OpenRouter
            </a>
            {
              ". Они не занимают видеопамять, но запросы уходят в интернет, и большинство моделей платные. Распознавание речи остаётся на вашем компьютере."
            }
          </p>
          <div className="connect-pick">
            <div className="field cloud-key">
              <label htmlFor="cloud-key">Ключ OpenRouter</label>
              <input
                id="cloud-key"
                type="password"
                autoComplete="off"
                placeholder="sk-or-…"
                value={key}
                onChange={(event) => {
                  setKey(event.target.value);
                }}
              />
            </div>
            <button type="submit" disabled={busy || key.trim() === ""}>
              Подключить
            </button>
          </div>
          <p className="install-note">
            {"Ключ создаётся на странице "}
            <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer">
              openrouter.ai/keys
            </a>
            . Шлюз хранит его у себя и никому не показывает.
          </p>
        </form>
      )}

      {cloud !== null && cloud.connected && (
        <div className="sheet">
          <div className="sheet-head">
            <p>
              {cloud.spent_usd === null
                ? `Расход неизвестен: ${cloud.error ?? "OpenRouter не ответил"}`
                : `В этом месяце потрачено ${formatUsd(cloud.spent_usd)} из ${formatUsd(cloud.monthly_limit_usd)}`}
            </p>
            {cloud.key_from_env ? (
              <span className="muted small">Ключ из настроек шлюза</span>
            ) : (
              <button
                type="button"
                className="button-secondary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Отключить OpenRouter? Список моделей сохранится.")) {
                    act(api.removeCloudKey, true);
                  }
                }}
              >
                {`Отключить ключ …${cloud.key_hint ?? ""}`}
              </button>
            )}
          </div>
          <form
            className="connect-pick"
            onSubmit={(event) => {
              event.preventDefault();
              act(
                () =>
                  api.configureCloud({ monthly_limit_usd: limitValue }).then((next) => {
                    setLimit(null);
                    return next;
                  }),
                false,
              );
            }}
          >
            <div className="field">
              <label htmlFor="cloud-limit">Предел в месяц, $</label>
              <input
                id="cloud-limit"
                inputMode="decimal"
                value={limit ?? String(cloud.monthly_limit_usd)}
                onChange={(event) => {
                  setLimit(event.target.value);
                }}
              />
            </div>
            {limit !== null && (
              <button type="submit" disabled={busy || !limitValid}>
                Сохранить
              </button>
            )}
          </form>
          <p className="install-note">
            Сверх предела платные модели не отвечают. Расход считается по всему ключу. Последний
            ответ может немного выйти за предел: его цена известна только после ответа.
          </p>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={cloud.private}
              disabled={busy}
              onChange={(event) => {
                const { checked } = event.target;
                act(() => api.configureCloud({ private: checked }), false);
              }}
            />
            {
              " Не отправлять провайдерам, которые сохраняют запросы. Часть бесплатных моделей с этим не работает."
            }
          </label>
        </div>
      )}

      {cloud !== null && !config.auth_required && (
        <p className="install-bad">
          {cloud.connected
            ? "У шлюза нет своего ключа: платные модели доступны каждому в вашей сети. Задайте AIGW_API_KEY в настройках шлюза."
            : "У шлюза нет своего ключа: после подключения платные модели будут доступны каждому в вашей сети. Сначала задайте AIGW_API_KEY в настройках шлюза."}
        </p>
      )}

      {cloud !== null && cloud.models.length > 0 && (
        <ul className="installed-list" aria-label="Добавленные облачные модели">
          {cloud.models.map((model) => (
            <li key={model.name} className="installed">
              <div className="installed-main">
                <span className="installed-name">{model.name}</span>
                <span className="small muted">
                  {`${model.title} · окно ${formatCount(model.context_length)} · ${priceText(model)}`}
                </span>
              </div>
              <button
                type="button"
                className="button-secondary button-quiet-danger"
                aria-label={`Убрать ${model.name}`}
                disabled={busy}
                onClick={() => {
                  act(() => api.deleteCloudModel(model.name), true);
                }}
              >
                Убрать
              </button>
            </li>
          ))}
        </ul>
      )}

      {connected && (
        <>
          <div className="history-search">
            <input
              type="search"
              aria-label="Поиск облачных моделей"
              placeholder="Название: claude, gpt, glm"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
              }}
            />
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={onlyFree}
              onChange={(event) => {
                setOnlyFree(event.target.checked);
              }}
            />
            {" Только бесплатные"}
          </label>
          {offers === null && error === null && <p className="muted">Загрузка…</p>}
          {offers !== null && found.length === 0 && <p className="muted">Ничего не нашлось</p>}
          {found.length > 0 && (
            <ul className="installed-list" aria-label="Каталог облачных моделей">
              {found.slice(0, SHOWN).map((offer) => (
                <li key={offer.id} className="installed">
                  <div className="installed-main">
                    <span className="installed-name">{offer.title}</span>
                    <span className="small muted">
                      {[
                        `окно ${formatCount(offer.context_length)}`,
                        priceText(offer),
                        offer.vision ? "видит картинки" : null,
                        offer.tools ? null : "не для агентов",
                      ]
                        .filter((part) => part !== null)
                        .join(" · ")}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="button-secondary"
                    aria-label={`Добавить ${offer.title}`}
                    disabled={busy || cloud.models.some((m) => m.model === offer.id)}
                    onClick={() => {
                      act(() => api.addCloudModel(offer.id, cloudName(offer.id, taken)), true);
                    }}
                  >
                    {cloud.models.some((m) => m.model === offer.id) ? "Добавлена" : "Добавить"}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {found.length > SHOWN && (
            <p className="muted">{`Показаны ${String(SHOWN)} из ${String(found.length)}: уточните поиск.`}</p>
          )}
        </>
      )}
    </section>
  );
}
