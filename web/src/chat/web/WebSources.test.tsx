import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { WebAnswer } from "../../api/types";
import { WebSources } from "./WebSources";

const WEB: WebAnswer = {
  queries: ["postgresql 19"],
  sources: [
    {
      url: "https://site.example/",
      title: "Новость",
      site: "site.example",
      date: null,
      text: "Вышел",
      full: true,
    },
  ],
};

it("под ответом видно, сколько страниц нашлось и сколько прочитано", () => {
  render(<WebSources web={{ ...WEB, found: 52 }} />);
  expect(
    screen.getByText("Искали: «postgresql 19» · найдено страниц: 52, прочитано: 1"),
  ).toBeVisible();
});

it("ответ сохранён до этапа 19.1 — счёта нет", () => {
  render(<WebSources web={WEB} />);
  expect(screen.getByText("Искали: «postgresql 19»")).toBeVisible();
});
