import type { WebAnswer } from "../../api/types";

/** Обрезка без половины эмодзи: одиночный суррогат база не сохранит. */
export function cut(text: string, length: number): string {
  return text.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");
}

const DAY = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", year: "numeric" });

/** «1 января 2027 г.» */
export function day(date: Date): string {
  return DAY.format(date);
}

/** Дата страницы `ГГГГ-ММ-ДД` — без сдвига на часовой пояс. */
export function pageDay(date: string): string {
  const [year = 0, month = 1, date_ = 1] = date.split("-").map(Number);
  return day(new Date(year, month - 1, date_));
}

/** Ответ для копирования: номера страниц без адресов ничего не значат. */
export function withSources(text: string, { sources }: WebAnswer): string {
  const lines = sources.map(
    ({ title, url }, index) =>
      `[${String(index + 1)}] ${title.trim().replace(/\s+/g, " ")} — ${url}`,
  );
  return [text.trimEnd(), "", "Источники:", ...lines].join("\n");
}

/** «Ищет: «a», «b»…» и «Искали: «a», «b»». */
export function quoted(queries: readonly string[]): string {
  return queries.map((query) => `«${query}»`).join(", ");
}
