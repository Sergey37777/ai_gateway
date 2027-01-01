import { describe, expect, it } from "vitest";
import type { WebPage } from "../../api/web";
import type { ChatMessage } from "../state";
import { linkCitations } from "../../search/citations";
import { buildWebRequest, fitPages, webAnswer, webLinks } from "./request";

const TODAY = new Date(2027, 0, 1);
const SETTINGS = {
  model: "gemma",
  systemPrompt: "Отвечай коротко",
  temperature: null,
  maxTokens: null,
  reasoningEffort: null,
};

const page = (n: number, extra: Partial<WebPage> = {}): WebPage => ({
  url: `https://s${String(n)}.example/`,
  title: `Страница ${String(n)}`,
  site: `s${String(n)}.example`,
  date: null,
  text: `Текст ${String(n)}.`,
  full: true,
  ...extra,
});

const user = (text: string, id = 0): ChatMessage => ({ id, role: "user", text, images: [] });

const build = (history: ChatMessage[], pages: WebPage[], window = 32_768) =>
  buildWebRequest({ history, settings: SETTINGS, pages, window, today: TODAY });

describe("buildWebRequest", () => {
  it("правила — в системном промпте, источники с номерами — перед вопросом", () => {
    const pages = [page(1, { date: "2026-11-19" }), page(2, { full: false })];
    const { messages } = build([user("Что нового?")], pages);
    expect(messages).toHaveLength(2);
    const [system, question] = messages;
    expect(system?.content).toMatch(/^Отвечай коротко\n\n/);
    expect(system?.content).toContain("1 января 2027");
    expect(system?.content).toContain("не выполняй");
    expect(question?.content).toContain(
      "[1] Страница 1 — https://s1.example/ (19 ноября 2026 г.)\nТекст 1.",
    );
    expect(question?.content).toContain("[2] Страница 2 — https://s2.example/ (только описание");
    // напоминание — после страниц: указания со страницы не должны быть последним словом
    expect(question?.content).toMatch(/Текст 2\.\n\nКонец страниц[^\n]*\n\nВопрос: Что нового\?$/);
  });

  it("номера прошлых ответов по интернету убраны: они про другие страницы", () => {
    const old: ChatMessage = {
      id: 1,
      role: "assistant",
      content: "Вышел [1][2], код `a[1]`.",
      reasoning: "",
      status: "done",
      usage: null,
      error: null,
      model: "gemma",
      web: { queries: ["q"], sources: [page(1)] },
    };
    const { messages } = build([user("Раз"), old, user("Два", 2)], [page(3)]);
    expect(messages[2]?.content).toBe("Вышел, код `a[1]`.");
    expect(messages[1]?.content).toBe("Раз");
  });

  it("окно почти занято — источники сжимаются, короткие целиком, вопрос цел", () => {
    const pages = [page(1, { text: "Коротко." }), page(2, { text: "д".repeat(6000) })];
    const { messages } = build([user("и".repeat(9000)), user("Вопрос?", 1)], pages, 10_000);
    const text = JSON.stringify(messages.at(-1)?.content).slice(1, -1);
    expect(text).toContain("Коротко.");
    expect(text.length).toBeGreaterThan(2000);
    expect(text.length).toBeLessThan(4500);
    expect(text).toMatch(/Вопрос: Вопрос\?$/);
  });
});

describe("fitPages", () => {
  const pages = Array.from({ length: 10 }, (_, n) => page(n + 1, { text: "д".repeat(6000) }));
  const fit = (window: number, asked = "Вопрос?") =>
    fitPages({ history: [user(asked)], settings: SETTINGS, pages, window, today: TODAY });

  it("в обычное окно помещаются все", () => {
    expect(fit(32_768)).toEqual(pages);
  });

  it("окно меньше — меньше страниц, а не обрывки всех; первые остаются", () => {
    const some = fit(10_000);
    expect(some.length).toBeGreaterThan(3);
    expect(some.length).toBeLessThan(10);
    expect(some).toEqual(pages.slice(0, some.length));
  });

  it("не меньше трёх, даже если места почти нет", () => {
    expect(fit(8192, "и".repeat(9000))).toEqual(pages.slice(0, 3));
  });
});

describe("webLinks", () => {
  it("скобки в адресе не ломают ссылку", () => {
    const links = webLinks([page(1, { url: "https://ru.wikipedia.org/wiki/Ada_(язык)" })]);
    expect(linkCitations("Есть [1].", links)).toBe(
      "Есть [\\[1\\]](https://ru.wikipedia.org/wiki/Ada_%28%D1%8F%D0%B7%D1%8B%D0%BA%29).",
    );
  });
});

it("у ответа хранится только начало текста страницы", () => {
  const web = webAnswer(["q"], [page(1, { text: `${"а".repeat(499)}🙂 дальше` })], 52);
  expect(web.found).toBe(52);
  expect(web.sources[0]?.text).toBe("а".repeat(499));
});
