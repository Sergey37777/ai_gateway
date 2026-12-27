import { expect, test } from "vitest";
import { linkCitations } from "./citations";

const LINKS = ["#a", "#b", "#c", null, "#e"];
const link = (n: number, href: string) => `[\\[${String(n)}\\]](${href})`;

test("номера становятся ссылками на место", () => {
  expect(linkCitations("В марте [3].", LINKS)).toBe(`В марте ${link(3, "#c")}.`);
  expect(linkCitations("**Да** [1][2]: так", LINKS)).toBe(
    `**Да** ${link(1, "#a")}${link(2, "#b")}: так`,
  );
});

test("несколько номеров в одних скобках и промежуток", () => {
  expect(linkCitations("[3, 5]", LINKS)).toBe(`${link(3, "#c")} ${link(5, "#e")}`);
  expect(linkCitations("[1–3]", LINKS)).toBe(`${link(1, "#a")} ${link(2, "#b")} ${link(3, "#c")}`);
});

test("чего не было и что удалено — обычный текст", () => {
  for (const text of ["[7]", "[0]", "[4]", "[2026]", "[3-1]", "[1-99999999]", "[пункт 1]"]) {
    expect(linkCitations(text, LINKS)).toBe(text);
  }
  expect(linkCitations("[3, 7]", LINKS)).toBe(`${link(3, "#c")} [7]`);
});

test("код и готовые ссылки не трогаются", () => {
  for (const text of ["`a[1]`", "```py\nx = a[1]\n```", "```\nне закрыт [1]", "[1](https://x.y)"]) {
    expect(linkCitations(text, LINKS)).toBe(text);
  }
  expect(linkCitations("`a[1]` и [1]", LINKS)).toBe(`\`a[1]\` и ${link(1, "#a")}`);
});
