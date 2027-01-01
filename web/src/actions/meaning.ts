/**
 * Одно и то же, сказанное другими словами. По одному смыслу решать нельзя: «Позвонить Анне» и
 * «Позвонить Петру» ближе, чем иные повторы. Поэтому сравниваются только пункты из одного места
 * записи. Пороги подобраны на настоящих встречах, в которых задачи искали по нескольку раз: у
 * повторов близость от 0,6, у разных дел рядом — до 0,58.
 */

const NEAR_SECONDS = 20;
const CLOSE = 0.6;
/** Предел `/v1/embeddings`. */
const MAX_TEXTS = 256;

export type Pair = readonly [string, string];
/** Один ли смысл у двух фраз; о паре, которую не сравнивали, — нет. */
export type Alike = (a: string, b: string) => boolean;
export type Compare = (pairs: readonly Pair[]) => Promise<Alike>;

export const unlike: Alike = () => false;

export function nearby(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && Math.abs(a - b) <= NEAR_SECONDS;
}

function closeness(a: readonly number[], b: readonly number[]): number {
  let [dot, first, second] = [0, 0, 0];
  a.forEach((value, index) => {
    const other = b[index] ?? 0;
    dot += value * other;
    first += value * value;
    second += other * other;
  });
  return first === 0 || second === 0 ? 0 : dot / Math.sqrt(first * second);
}

const key = (a: string, b: string) => JSON.stringify(a < b ? [a, b] : [b, a]);

/** Сравнение с памятью о прошлых текстах. `null` — модели нет; сбой не мешает: повтор лишь не узнают. */
export function createCompare(embed: ((texts: string[]) => Promise<number[][]>) | null): Compare {
  const vectors = new Map<string, readonly number[]>();

  return async (pairs) => {
    if (embed === null) return unlike;
    const fresh = [...new Set(pairs.flat())].filter((text) => !vectors.has(text));
    try {
      for (let at = 0; at < fresh.length; at += MAX_TEXTS) {
        const texts = fresh.slice(at, at + MAX_TEXTS);
        // oxlint-disable-next-line no-await-in-loop -- модель считает на процессоре: по очереди
        const found = await embed(texts);
        texts.forEach((text, index) => vectors.set(text, found[index] ?? []));
      }
    } catch {
      return unlike;
    }
    const same = new Set(
      pairs
        .filter(([a, b]) => closeness(vectors.get(a) ?? [], vectors.get(b) ?? []) >= CLOSE)
        .map(([a, b]) => key(a, b)),
    );
    return (a, b) => same.has(key(a, b));
  };
}
