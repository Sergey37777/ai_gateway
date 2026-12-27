import { useState } from "react";
import type { CatalogItem, ModelDetails } from "../api/models";
import {
  formatCount,
  formatGb,
  formatTokens,
  maxContext,
  qualityOf,
  recommend,
  type Memory,
} from "./fit";
import { InstallForm } from "./InstallForm";

export type DetailsState = ModelDetails | { error: string } | undefined;

interface Props {
  item: CatalogItem;
  details: DetailsState;
  memory: Memory;
  tokens: number;
  taken: ReadonlySet<string>;
  onInstall: (body: { source: string; name: string; context_length: number }) => Promise<void>;
  /** Сразу раскрыта: модель открыта по точному имени. */
  initiallyOpen?: boolean;
}

interface Verdict {
  kind: "loading" | "full" | "poor" | "partial" | "none" | "unknown";
  title: string;
  detail: string;
}

function verdict(
  item: CatalogItem,
  details: DetailsState,
  memory: Memory,
  tokens: number,
): Verdict {
  if (item.gated) {
    return {
      kind: "unknown",
      title: "По заявке",
      detail: "Автор открывает файлы после согласия с условиями на Hugging Face",
    };
  }
  if (details === undefined) return { kind: "loading", title: "Считаем…", detail: "" };
  if ("error" in details) {
    return { kind: "unknown", title: "Не прочитать", detail: details.error };
  }
  const best = recommend(details, tokens, memory.budget);
  if (best === null) {
    return {
      kind: "none",
      title: "Не установить",
      detail: details.sharded
        ? "Файлы разбиты на части, Ollama такие не ставит — поищите сборку другого автора"
        : "В репозитории нет подходящих файлов GGUF",
    };
  }
  const size = `${best.variant.tag}, ${formatGb(best.variant.size)}`;
  if (best.context === null) return { kind: "unknown", title: "Неизвестно", detail: size };
  if (best.fit === "full") {
    const limit = maxContext(details, best.variant, memory.budget);
    const poor = qualityOf(best.variant.tag) === "poor";
    return {
      kind: poor ? "poor" : "full",
      title: poor ? "Только сильно сжатая" : "Поместится",
      detail: `${size} · окно до ${formatTokens(limit?.tokens ?? best.context.tokens)}`,
    };
  }
  const need = `${size} · нужно ${formatGb(best.bytes)} из ${formatGb(memory.budget)}`;
  return best.fit === "partial"
    ? { kind: "partial", title: "Частично в RAM", detail: need }
    : { kind: "none", title: "Слишком большая", detail: need };
}

/** Строка каталога: модель, вердикт для этой видеокарты, форма установки. */
export function CatalogCard({
  item,
  details,
  memory,
  tokens,
  taken,
  onInstall,
  initiallyOpen = false,
}: Props) {
  const [open, setOpen] = useState(initiallyOpen);
  const { kind, title, detail } = verdict(item, details, memory, tokens);
  const ready =
    !item.gated && details !== undefined && !("error" in details) && details.variants.length > 0;
  const [author = "", repo = item.title] = item.title.includes("/")
    ? item.title.split("/")
    : ["", item.title];
  const context = item.context_length;
  return (
    <li className={`model model-${kind}`}>
      <div className="model-head">
        <div className="model-main">
          <h4 className="model-title">{repo.replace(/-GGUF$/i, "")}</h4>
          <p className="model-meta">
            {author !== "" && <span>{author}</span>}
            {item.downloads > 0 && <span>{`${formatCount(item.downloads)} загрузок`}</span>}
            {context !== null && <span>{`предел окна ${formatTokens(context)}`}</span>}
            {ready && details.vision && <span className="badge">видит картинки</span>}
            {item.source.startsWith("hf.co/") && (
              <a
                href={`https://huggingface.co/${item.source.slice("hf.co/".length)}`}
                target="_blank"
                rel="noreferrer"
              >
                описание
              </a>
            )}
          </p>
        </div>
        <div className="model-verdict">
          <strong>{title}</strong>
          {detail !== "" && <span>{detail}</span>}
        </div>
        <button
          type="button"
          className="button-secondary"
          disabled={!ready}
          aria-expanded={open && ready}
          aria-label={`${open ? "Свернуть" : "Выбрать"} ${repo}`}
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          {open && ready ? "Свернуть" : "Выбрать"}
        </button>
      </div>
      {open && ready && (
        <InstallForm
          details={details}
          memory={memory}
          tokens={tokens}
          taken={taken}
          onInstall={onInstall}
        />
      )}
    </li>
  );
}
