/** Поместится ли модель в видеопамять: бюджет, выбор варианта, предел окна. Чистые функции. */

import type { ContextSize, GpuInfo, ModelDetails, ModelVariant } from "../api/models";

const MIB = 1024 * 1024;

export interface Memory {
  total: number;
  /** Занято системой (рабочий стол, другие программы). */
  system: number;
  /** Место, оставленное под распознавание. */
  whisper: number;
  /** Сколько остаётся чат-модели. */
  budget: number;
}

/** `manualGb` — объём, заданный руками, когда видеокарту определить не удалось. */
export function memoryOf(info: GpuInfo, keepWhisper: boolean, manualGb: number): Memory {
  const total = (info.gpu?.total_mb ?? manualGb * 1024) * MIB;
  const system = Math.min(info.baseline_mb * MIB, total);
  const whisper = keepWhisper ? Math.min(info.whisper_mb * MIB, total - system) : 0;
  return { total, system, whisper, budget: Math.max(total - system - whisper, 0) };
}

/** `full` — целиком на видеокарте, `partial` — часть уйдёт в RAM, `none` — слишком большая. */
export type Fit = "full" | "partial" | "none";

export function fitOf(bytes: number, budget: number): Fit {
  if (bytes <= budget) return "full";
  return bytes <= budget * 2 ? "partial" : "none";
}

/** Насколько сжатие портит ответы — по числу бит в названии квантования. */
export type Quality = "good" | "reduced" | "poor";

export function qualityOf(tag: string): Quality {
  const bits = /Q(\d+)/i.exec(tag)?.[1];
  if (bits === undefined) return "good";
  if (Number(bits) >= 4) return "good";
  return Number(bits) === 3 ? "reduced" : "poor";
}

/** Окно `tokens` или ближайшее меньшее из предложенных; у модели с малым пределом — предел. */
export function contextFor(details: ModelDetails, tokens: number): ContextSize | null {
  let found: ContextSize | null = null;
  for (const size of details.context) if (size.tokens <= tokens) found = size;
  return found ?? details.context[0] ?? null;
}

export function neededBytes(variant: ModelVariant, context: ContextSize | null): number {
  return variant.base_bytes + (context?.bytes ?? 0);
}

/** Самое большое окно, с которым вариант помещается целиком; `null` — ни с каким. */
export function maxContext(
  details: ModelDetails,
  variant: ModelVariant,
  budget: number,
): ContextSize | null {
  let found: ContextSize | null = null;
  for (const size of details.context) {
    if (neededBytes(variant, size) <= budget) found = size;
  }
  return found;
}

export interface Recommendation {
  variant: ModelVariant;
  context: ContextSize | null;
  bytes: number;
  fit: Fit;
}

/**
 * Лучший вариант под окно `tokens`: самый точный из помещающихся целиком (без f16 — он вдвое больше
 * восьмибитного, а разницы не слышно). Ничего не помещается — самый маленький из приличных.
 */
export function recommend(
  details: ModelDetails,
  tokens: number,
  budget: number,
): Recommendation | null {
  const context = contextFor(details, tokens);
  const compact = details.variants.filter((v) => !/F(16|32)$/i.test(v.tag));
  const variants = compact.length > 0 ? compact : details.variants;
  let best: ModelVariant | null = null;
  for (const variant of variants) {
    if (neededBytes(variant, context) <= budget && (best === null || variant.size >= best.size)) {
      best = variant;
    }
  }
  best ??= variants.find((v) => qualityOf(v.tag) === "good") ?? variants[0] ?? null;
  if (best === null) return null;
  const bytes = neededBytes(best, context);
  return { variant: best, context, bytes, fit: fitOf(bytes, budget) };
}

/** Стоит ли показывать модель при фильтре «помещаются»: целиком и без грубого сжатия. */
export function isGoodFit(recommendation: Recommendation | null): boolean {
  return (
    recommendation !== null &&
    recommendation.fit === "full" &&
    qualityOf(recommendation.variant.tag) !== "poor"
  );
}

const oneDigit = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 });
const compactNumber = new Intl.NumberFormat("ru", {
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Гигабайты в двоичном счёте — как объём видеопамяти на коробке. */
export function formatGb(bytes: number): string {
  return `${oneDigit.format(bytes / (1024 * MIB))} ГБ`;
}

export function formatTokens(tokens: number): string {
  if (tokens < 1024) return String(tokens);
  return tokens < MIB ? `${oneDigit.format(tokens / 1024)}k` : `${oneDigit.format(tokens / MIB)}M`;
}

export function formatCount(count: number): string {
  return compactNumber.format(count);
}

/** Имя модели в шлюзе из источника: `hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M` → `qwen3-8b-q4_k_m`. */
export function suggestName(source: string, taken: ReadonlySet<string>): string {
  const [path = "", tag = ""] = source.replace(/^hf\.co\//, "").split(":");
  const title = (path.split("/").pop() ?? "").replace(/[-_.]?gguf$/i, "");
  const base = [title, tag === "latest" ? "" : tag]
    .filter((part) => part !== "")
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 58);
  let name = base === "" ? "model" : base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}-${String(n)}`;
  return name;
}

/** Похоже ли на точный адрес модели, а не на поисковый запрос. */
export function looksLikeSource(text: string): boolean {
  return /^\S+$/.test(text) && /hf\.co\/|huggingface\.co\/|ollama\.com\/|:/.test(text);
}
