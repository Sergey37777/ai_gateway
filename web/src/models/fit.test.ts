import { expect, test } from "vitest";
import type { GpuInfo, ModelDetails } from "../api/models";
import {
  contextFor,
  fitOf,
  formatGb,
  formatTokens,
  isGoodFit,
  looksLikeSource,
  maxContext,
  memoryOf,
  qualityOf,
  recommend,
  suggestName,
} from "./fit";

const GIB = 1024 ** 3;
const INFO: GpuInfo = {
  gpu: { name: "RTX", total_mb: 16384, used_mb: 9000 },
  baseline_mb: 2048,
  baseline_known: true,
  whisper_mb: 2048,
};

function variant(tag: string, gb: number) {
  return { source: `hf.co/a/b:${tag}`, tag, size: gb * GIB, base_bytes: (gb + 1) * GIB };
}

const DETAILS: ModelDetails = {
  source: "hf.co/a/b",
  context_length: 131072,
  vision: false,
  sharded: false,
  variants: [variant("Q2_K", 4), variant("Q4_K_M", 7), variant("Q8_0", 12), variant("BF16", 13)],
  context: [
    { tokens: 8192, bytes: 1 * GIB },
    { tokens: 32768, bytes: 3 * GIB },
    { tokens: 131072, bytes: 12 * GIB },
  ],
};

test("бюджет: всего минус система и запас под Whisper", () => {
  expect(memoryOf(INFO, true, 16).budget).toBe(12 * GIB);
  expect(memoryOf(INFO, false, 16).budget).toBe(14 * GIB);
  // видеокарты нет — объём задан руками
  expect(memoryOf({ ...INFO, gpu: null, baseline_mb: 0 }, false, 24).budget).toBe(24 * GIB);
  // места меньше, чем занято: не уходить в минус
  expect(memoryOf({ ...INFO, baseline_mb: 99_999 }, true, 16).budget).toBe(0);
});

test("рекомендация — самый точный вариант, который помещается целиком", () => {
  expect(recommend(DETAILS, 32768, 12 * GIB)).toMatchObject({
    variant: { tag: "Q4_K_M" },
    context: { tokens: 32768 },
    fit: "full",
  });
  // f16 не предлагается, даже если помещается
  expect(recommend(DETAILS, 8192, 40 * GIB)?.variant.tag).toBe("Q8_0");
  // помещается только грубо сжатый — он и предлагается, но фильтр его не считает удачным
  const poor = recommend(DETAILS, 32768, 8 * GIB);
  expect(poor?.variant.tag).toBe("Q2_K");
  expect(isGoodFit(poor)).toBe(false);
  // не помещается ничего — приличный вариант с честной пометкой
  expect(recommend(DETAILS, 32768, 6 * GIB)).toMatchObject({
    variant: { tag: "Q4_K_M" },
    fit: "partial",
  });
  expect(recommend(DETAILS, 32768, 2 * GIB)?.fit).toBe("none");
  expect(recommend({ ...DETAILS, variants: [] }, 32768, 9 * GIB)).toBeNull();
});

test("окно: ближайшее доступное и наибольшее помещающееся", () => {
  expect(contextFor(DETAILS, 65536)?.tokens).toBe(32768);
  expect(contextFor(DETAILS, 2048)?.tokens).toBe(8192);
  expect(contextFor({ ...DETAILS, context: [] }, 8192)).toBeNull();
  const q4 = variant("Q4_K_M", 7);
  expect(maxContext(DETAILS, q4, 11 * GIB)?.tokens).toBe(32768);
  expect(maxContext(DETAILS, q4, 20 * GIB)?.tokens).toBe(131072);
  expect(maxContext(DETAILS, q4, 5 * GIB)).toBeNull();
});

test("границы и подписи", () => {
  expect([fitOf(10, 10), fitOf(11, 10), fitOf(21, 10)]).toEqual(["full", "partial", "none"]);
  expect(["UD-Q4_K_XL", "IQ3_M", "UD-IQ2_XXS", "BF16", "12b"].map(qualityOf)).toEqual([
    "good",
    "reduced",
    "poor",
    "good",
    "good",
  ]);
  expect(formatGb(7.25 * GIB)).toBe("7,3 ГБ");
  expect([
    formatTokens(32768),
    formatTokens(40960),
    formatTokens(262144),
    formatTokens(1048576),
  ]).toEqual(["32k", "40k", "256k", "1M"]);
});

test("имя модели: из источника, без занятых", () => {
  const none = new Set<string>();
  expect(suggestName("hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M", none)).toBe("qwen3-8b-q4_k_m");
  expect(suggestName("gemma4:12b", new Set(["gemma4-12b"]))).toBe("gemma4-12b-2");
  expect(suggestName("qwen3:latest", none)).toBe("qwen3");
  expect(suggestName(`hf.co/a/${"x".repeat(90)}:Q4_0`, none).length).toBeLessThanOrEqual(60);
});

test("точный адрес отличается от поискового запроса", () => {
  expect(looksLikeSource("gemma4:12b")).toBe(true);
  expect(looksLikeSource("https://huggingface.co/a/b")).toBe(true);
  expect(looksLikeSource("qwen coder")).toBe(false);
  expect(looksLikeSource("что: нового")).toBe(false);
});
