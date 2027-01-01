import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { userMessage } from "../api/errors";
import * as modelsApi from "../api/models";
import type { CatalogItem, GpuInfo, ModelList } from "../api/models";
import type { UiConfig } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { Parts, type Part } from "../components/Parts";
import { usePolling } from "../history/poll";
import { CatalogCard } from "./CatalogCard";
import { formatGb, formatTokens, isGoodFit, looksLikeSource, memoryOf, recommend } from "./fit";
import { InstalledList } from "./InstalledList";
import { MemoryBar } from "./MemoryBar";
import { readModelsSettings, storeModelsSettings, type ModelsSettings } from "./settings";
import { useDetails } from "./useDetails";

type Deps = Partial<typeof modelsApi>;

interface Props {
  config: UiConfig;
  /** Набор чат-моделей изменился — перечитать `/ui/config`. */
  onModelsChange: () => void;
  /** Раздел облачных моделей. */
  cloud?: ReactNode;
  /** Подмена API в тестах. */
  deps?: Deps;
}

type PartId = "installed" | "catalog" | "cloud";

const SEARCH_DELAY = 400;
const POLL_INTERVAL = 1500;
const PAGE = 15;
const TARGETS = [8192, 16384, 32768, 65536, 131072, 262144];

function exactItem(source: string): CatalogItem {
  return {
    source,
    title: source.replace(/^hf\.co\//, ""),
    downloads: 0,
    likes: 0,
    context_length: null,
    gated: false,
  };
}

/** Модели под свою видеокарту: память, установленные, каталог с оценкой и установкой. */
export function ModelsScreen({ config, onModelsChange, cloud, deps }: Props) {
  const api = { ...modelsApi, ...deps };
  const { getGpu, listModels, searchCatalog } = api;
  const [settings, setSettings] = useState(readModelsSettings);
  const [manualText, setManualText] = useState(() => String(settings.manualGb));
  const [gpu, setGpu] = useState<GpuInfo | null>(null);
  const [list, setList] = useState<ModelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  // объект, а не строка: повтор после ошибки — тот же запрос ещё раз
  const [search, setSearch] = useState({ q: "" });
  const query = search.q;
  const [everyone, setEveryone] = useState(false);
  const [onlyFit, setOnlyFit] = useState(true);
  const [part, setPart] = useState<PartId>("installed");
  const [limit, setLimit] = useState(PAGE);
  const [found, setFound] = useState<CatalogItem[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  // состав моделей, о котором уже знают остальные экраны
  const shared = useRef<string | null>(null);

  const change = (patch: Partial<ModelsSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    storeModelsSettings(next);
  };

  const reload = useCallback(
    () =>
      listModels().then(
        (next) => {
          setList(next);
          setError(null);
          const key = next.data.map((m) => `${m.name}:${String(m.context_length)}`).join(" ");
          if (shared.current !== null && shared.current !== key) onModelsChange();
          shared.current = key;
        },
        (e: unknown) => {
          setError(userMessage(e));
        },
      ),
    [listModels, onModelsChange],
  );

  const reloadGpu = useCallback(() => {
    getGpu().then(setGpu, (e: unknown) => {
      setError(userMessage(e));
    });
  }, [getGpu]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const active =
    list !== null &&
    (list.installs.some((i) => i.stage !== "failed") || list.data.some((m) => m.checking));
  usePolling(reload, POLL_INTERVAL, active);

  // замер освобождает видеокарту: после него фон системы известен точнее
  useEffect(() => {
    if (!active) reloadGpu();
  }, [active, reloadGpu]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const q = input.trim();
      setSearch((current) => (current.q === q ? current : { q }));
      setLimit(PAGE);
    }, SEARCH_DELAY);
    return () => {
      window.clearTimeout(timer);
    };
  }, [input]);

  const exact = looksLikeSource(query);
  useEffect(() => {
    if (exact) return undefined;
    const stop = new AbortController();
    searchCatalog({ q: search.q, everyone }, stop.signal).then(
      (items) => {
        if (stop.signal.aborted) return;
        setFound(items);
        setSearchError(null);
      },
      (e: unknown) => {
        if (!stop.signal.aborted) setSearchError(userMessage(e));
      },
    );
    return () => {
      stop.abort();
    };
  }, [search, everyone, exact, searchCatalog]);

  const items = exact ? [exactItem(query)] : (found ?? []);
  const shown = items.slice(0, limit);
  const details = useDetails(
    shown.filter((item) => !item.gated).map((item) => item.source),
    api.getModelDetails,
  );

  const act = (work: Promise<void>) => {
    work.then(reload, (e: unknown) => {
      setError(userMessage(e));
    });
  };

  const memory = gpu === null ? null : memoryOf(gpu, settings.keepWhisper, settings.manualGb);
  const installedNames = new Set(list?.data.map((m) => m.name));
  const taken = new Set([
    ...config.models.map((m) => m.id),
    ...installedNames,
    ...(list?.installs.filter((i) => i.stage !== "failed").map((i) => i.name) ?? []),
  ]);
  const visible =
    memory === null
      ? []
      : shown.filter((item) => {
          if (exact || !onlyFit) return true;
          if (item.gated) return false;
          const state = details.get(item.source);
          if (state === undefined) return true;
          return !("error" in state) && isGoodFit(recommend(state, settings.tokens, memory.budget));
        });
  const pending = shown.some((item) => !item.gated && !details.has(item.source));

  const parts: Part<PartId>[] = [
    {
      id: "installed",
      label: "Установленные",
      column: "main",
      content: (
        <>
          {" "}
          {list !== null && (
            <section aria-labelledby="models-installed" className="stack">
              <h3 id="models-installed">Чат-модели</h3>
              <InstalledList
                list={list}
                fixed={config.models.filter(
                  (m) => m.kind === "chat" && m.cloud !== true && !installedNames.has(m.id),
                )}
                onContext={(name, tokens) => {
                  act(api.setModelContext(name, tokens));
                }}
                onCheck={(name) => {
                  act(api.checkModel(name));
                }}
                onDelete={(name) => {
                  const model = list.data.find((m) => m.name === name);
                  if (
                    model !== undefined &&
                    !window.confirm(`Удалить модель ${name} с диска (${formatGb(model.size)})?`)
                  ) {
                    return;
                  }
                  act(api.deleteModel(name));
                }}
                onAdopt={(source) => {
                  setInput(source);
                  setSearch({ q: source });
                  setPart("catalog");
                }}
              />
            </section>
          )}
          <p className="muted">
            {"Эти модели можно подключить к ИИ-агенту: "}
            <a href="#connect">инструкция для OpenCode</a>.
          </p>
        </>
      ),
    },
    {
      id: "catalog",
      label: "Каталог",
      column: "main",
      content: (
        <section aria-labelledby="models-catalog" className="stack">
          <h3 id="models-catalog">Каталог локальных моделей</h3>
          <div className="history-search">
            <input
              type="search"
              aria-label="Поиск моделей"
              placeholder="Название, ссылка Hugging Face или имя в Ollama (gemma4:12b)"
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
              }}
            />
          </div>
          <div className="models-options">
            <label>
              {"Нужное окно "}
              <select
                value={settings.tokens}
                onChange={(event) => {
                  change({ tokens: Number(event.target.value) });
                }}
              >
                {TARGETS.map((count) => (
                  <option key={count} value={count}>
                    {formatTokens(count)}
                  </option>
                ))}
              </select>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={onlyFit}
                onChange={(event) => {
                  setOnlyFit(event.target.checked);
                }}
              />
              {" Только те, что поместятся"}
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={everyone}
                onChange={(event) => {
                  setEveryone(event.target.checked);
                }}
              />
              {" Все авторы, включая любительские сборки"}
            </label>
          </div>
          {searchError !== null && !exact && (
            <ErrorBanner
              message={searchError}
              onRetry={() => {
                setSearch({ q: query });
              }}
            />
          )}
          {found === null && searchError === null && !exact && <p className="muted">Загрузка…</p>}
          {memory !== null && visible.length > 0 && (
            <ul className="model-list">
              {visible.map((item) => (
                <CatalogCard
                  key={item.source}
                  item={item}
                  details={details.get(item.source)}
                  memory={memory}
                  tokens={settings.tokens}
                  taken={taken}
                  initiallyOpen={exact}
                  onInstall={async (body) => {
                    await api.installModel(body);
                    await reload();
                    // ход установки виден среди установленных
                    setPart("installed");
                  }}
                />
              ))}
            </ul>
          )}
          {(found !== null || exact) &&
            !pending &&
            visible.length === 0 &&
            searchError === null && (
              <p className="muted">
                {shown.length === 0
                  ? "Ничего не нашлось."
                  : "Среди показанных ни одна не помещается целиком — уменьшите окно или снимите фильтр."}
              </p>
            )}
          {items.length > limit && (
            <button
              type="button"
              className="button-secondary history-more"
              onClick={() => {
                setLimit((n) => n + PAGE);
              }}
            >
              Показать ещё
            </button>
          )}
        </section>
      ),
    },
  ];
  if (cloud !== undefined) {
    parts.push({ id: "cloud", label: "Облако и шлюзы", column: "main", content: cloud });
  }

  return (
    <div className="models">
      {error !== null && (
        <ErrorBanner
          message={error}
          onRetry={() => {
            void reload();
            reloadGpu();
          }}
        />
      )}

      {gpu !== null && memory !== null && (
        <section className="sheet" aria-labelledby="models-gpu">
          <div className="sheet-head">
            <h3 id="models-gpu">{gpu.gpu?.name ?? "Видеокарта не найдена"}</h3>
            <p className="models-budget">{`Для модели — ${formatGb(memory.budget)}`}</p>
          </div>
          <MemoryBar memory={memory} />
          <div className="models-options">
            {gpu.gpu === null && (
              <label>
                {"Видеопамять, ГБ "}
                <input
                  type="number"
                  min={1}
                  max={1024}
                  value={manualText}
                  onChange={(event) => {
                    // пустое поле — ещё не ответ: считаем по прежнему объёму
                    setManualText(event.target.value);
                    const value = Number(event.target.value);
                    if (value > 0) change({ manualGb: value });
                  }}
                />
              </label>
            )}
            <label className="checkbox">
              <input
                type="checkbox"
                checked={settings.keepWhisper}
                onChange={(event) => {
                  change({ keepWhisper: event.target.checked });
                }}
              />
              {" Оставить место для распознавания речи"}
            </label>
          </div>
          {!gpu.baseline_known && gpu.gpu !== null && (
            <p className="install-note">
              Сейчас в видеопамяти загружена модель, поэтому «система» завышена. Откройте вкладку,
              когда модель выгрузится, — расчёт уточнится.
            </p>
          )}
        </section>
      )}

      <Parts<PartId> label="Разделы моделей" parts={parts} selected={part} onSelect={setPart} />
    </div>
  );
}
