/**
 * Одно ли и то же сказано двумя короткими фразами. Сравниваются основы слов: модель называет одну
 * задачу чуть по-разному. Пороги подобраны на настоящих встречах, распознанных дважды.
 */

const STEM = 5;
const MIN_COMMON = 2;
/** Доля общих основ от более короткой фразы и от всех основ обеих. */
const MIN_SHARE = 0.6;
const MIN_TOTAL = 0.3;

/** Слова, которые есть в любой задаче, и служебные длиннее двух букв. */
const COMMON = new Set(["для", "или", "как", "что", "это", "чтобы", "сделать", "настроить"]);
COMMON.add("добавить");

function stems(text: string): Set<string> {
  const words =
    text
      .toLowerCase()
      .replaceAll("ё", "е")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(
    words.filter((word) => word.length > 2 && !COMMON.has(word)).map((word) => word.slice(0, STEM)),
  );
}

export function similar(a: string, b: string): boolean {
  const [first, second] = [stems(a), stems(b)];
  const common = [...first].filter((stem) => second.has(stem)).length;
  const total = first.size + second.size - common;
  if (total === 0) return false;
  if (common === total) return true;
  const shorter = Math.min(first.size, second.size);
  return common >= MIN_COMMON && common / shorter >= MIN_SHARE && common / total >= MIN_TOTAL;
}
