import { expect, test } from "vitest";
import { page } from "./fixtures";
import { changed, draftOf, filled, problems, SECTIONS } from "./sections";

test("разделы: порядок и обязательные — как на сервере", () => {
  expect(SECTIONS.map(({ id }) => id)).toEqual([
    "problem",
    "symptoms",
    "cause",
    "solution",
    "verification",
    "failed_attempts",
    "applies_to",
  ]);
  expect(SECTIONS.filter((s) => s.required).map((s) => s.id)).toEqual(["problem", "solution"]);
});

test("черновик заполнен пустыми разделами, отправляются только непустые", () => {
  const draft = draftOf(page());
  expect(draft.sections.cause).toBe("");
  draft.sections.cause = "  ";
  expect(filled(draft)).toEqual(page().sections);
});

test("problems: обязательные поля и пределы", () => {
  expect(problems(draftOf(page()))).toEqual([]);
  const draft = draftOf({ title: " ", sections: { problem: "x", solution: " " } });
  expect(problems(draft)).toEqual(["Заполните «Название»", "Заполните «Решение»"]);
  draft.title = "я".repeat(201);
  draft.sections.solution = "я".repeat(8001);
  expect(problems(draft)).toEqual([
    "«Название»: 201 из 200 знаков",
    "«Решение»: 8001 из 8000 знаков",
  ]);
  // знак вне базовой плоскости сервер считает за один
  draft.title = "🙂".repeat(200);
  draft.sections.solution = "я".repeat(8000);
  expect(problems(draft)).toEqual([]);
});

test("problems: страница целиком", () => {
  const draft = draftOf({
    title: "t",
    sections: {
      problem: "я".repeat(2000),
      symptoms: "я".repeat(3000),
      cause: "я".repeat(2000),
      solution: "я".repeat(8000),
    },
  });
  expect(problems(draft)).toEqual(["Страница целиком длиннее 15 000 знаков — сократите её"]);
});

test("changed не замечает пробелов по краям", () => {
  const before = draftOf(page());
  const after = draftOf(page());
  after.sections.problem += "\n ";
  expect(changed(before, after)).toEqual([]);
  after.sections.cause = "wincred";
  after.sections.solution = "";
  expect(changed(before, after)).toEqual(["cause", "solution"]);
});
