import { expect, test } from "vitest";
import { buildSources } from "./context";
import { DIALOG_HIT, DOCUMENT_HIT, hit } from "./fixtures";

test("фрагменты пронумерованы и подписаны: что это, когда и где", () => {
  const { sources, context } = buildSources([hit(), DOCUMENT_HIT, DIALOG_HIT], 10_000);
  expect(sources).toHaveLength(3);
  expect(context).toBe(
    [
      "[1] Запись «Планёрка», 12 декабря 2026 г., 12:34–13:21\nАнна: выкатываемся в конце марта",
      "[2] Документ «План релиза», 12 декабря 2026 г., раздел «План › Сроки»\n" +
        "## Сроки\n\nЗапуск перенесён",
      "[3] Диалог «Про релиз», 12 декабря 2026 г., ответ на «Когда релиз?»\nВ марте",
    ].join("\n\n"),
  );
});

test("не больше 12 фрагментов", () => {
  const many = Array.from({ length: 20 }, (_, i) => hit({ text: `т${String(i)}` }));
  const { sources, context } = buildSources(many, 100_000);
  expect(sources.map((s) => s.text)).toEqual(many.slice(0, 12).map((s) => s.text));
  expect(context).not.toContain("[13]");
});

test("бюджет окна: лучшие по порядку, пока помещаются; один — всегда", () => {
  const big = [hit({ text: "а".repeat(1500) }), hit({ text: "б".repeat(1500) }), hit()];
  const { sources, context } = buildSources(big, 2000);
  expect(sources.map((s) => s.text[0])).toEqual(["а"]);
  expect(context.length).toBeLessThanOrEqual(2000);
  expect(buildSources(big, 100).sources).toHaveLength(1);
});
