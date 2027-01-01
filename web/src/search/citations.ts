/** Номера фрагментов `[3]` в ответе модели → ссылки на место, откуда фрагмент взят (этап 11). */

const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/;
const NUMBERS = String.raw`\d{1,3}(?:\s*[–—-]\s*\d{1,3})?`;
// `](` — уже ссылка
const BRACKETS = new RegExp(String.raw`\[(${NUMBERS}(?:\s*[,;]\s*${NUMBERS})*)\](?!\()`, "g");

const SPACED = new RegExp(String.raw`[ \t]*${BRACKETS.source}`, "g");

/** Ответ без номеров источников; код не трогается. */
export function stripCitations(markdown: string): string {
  return markdown
    .split(CODE)
    .map((piece, index) => (index % 2 === 1 ? piece : piece.replace(SPACED, "")))
    .join("");
}

/** «3» → [3], «2–4» → [2, 3, 4]; промежуток наоборот — ничего. */
function expand(part: string): number[] {
  const [from = 0, to = from] = (part.match(/\d+/g) ?? []).map(Number);
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

/**
 * `links[n - 1]` — адрес фрагмента `n`; `null` — источник удалён. Номер без адреса остаётся
 * текстом. Код не трогается: `a[1]` в нём — не ссылка на источник.
 */
export function linkCitations(markdown: string, links: readonly (string | null)[]): string {
  const link = (n: number) => links[n - 1] ?? null;
  return markdown
    .split(CODE)
    .map((piece, index) =>
      index % 2 === 1
        ? piece
        : piece.replace(BRACKETS, (whole, inner: string) => {
            const numbers = inner.split(/[,;]/).flatMap(expand);
            if (!numbers.some((n) => link(n) !== null)) return whole;
            return numbers
              .map((n) => {
                const href = link(n);
                return href === null ? `[${String(n)}]` : `[\\[${String(n)}\\]](${href})`;
              })
              .join(" ");
          }),
    )
    .join("");
}
