import { expect, test } from "vitest";
import type { WebSource } from "../../api/types";
import { withSources } from "./text";

function source(change: Partial<WebSource>): WebSource {
  return {
    url: "https://a.ru/1",
    title: "Т",
    site: "a.ru",
    date: null,
    text: "",
    full: true,
    ...change,
  };
}

test("к скопированному ответу добавляются адреса по номерам", () => {
  const sources = [
    source({ title: "Первая\n страница" }),
    source({ title: "Вторая", url: "https://b.ru/2" }),
  ];
  expect(withSources("Вышла 18-я версия [2].\n", { queries: ["q"], sources })).toBe(
    "Вышла 18-я версия [2].\n\nИсточники:\n[1] Первая страница — https://a.ru/1\n[2] Вторая — https://b.ru/2",
  );
});
