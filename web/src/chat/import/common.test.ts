import { describe, expect, test } from "vitest";
import { cleanText, fenced, finish, type Draft } from "./common";

const NOW = new Date("2026-11-30T12:00:00Z");

function draft(role: Draft["role"], text: string, extra: Partial<Draft> = {}): Draft {
  return { role, text, reasoning: "", model: null, ...extra };
}

function base(drafts: Draft[], extra: Partial<Parameters<typeof finish>[0]> = {}) {
  return {
    source: "claude" as const,
    id: "c1",
    title: "Диалог",
    created: new Date("2024-03-01T10:00:00Z"),
    updated: new Date("2024-03-02T10:00:00Z"),
    drafts,
    ...extra,
  };
}

describe("cleanText", () => {
  test("убирает служебные маркеры цитат, NUL и края", () => {
    expect(cleanText("  Ответ\ue200cite\ue202turn0search0\ue201 тут【4:0†source】.\u0000 ")).toBe(
      "Ответ тут.",
    );
  });
});

describe("fenced", () => {
  test("ограда длиннее любой серии обратных кавычек внутри", () => {
    expect(fenced("a.md", "x\n````js\ny\n````")).toBe(
      "**Вложение: a.md**\n\n`````\nx\n````js\ny\n````\n`````",
    );
    expect(fenced("b.txt", "просто")).toBe("**Вложение: b.txt**\n\n```\nпросто\n```");
  });
});

describe("finish", () => {
  test("склеивает подряд идущие сообщения одной роли", () => {
    const result = finish(
      base([
        draft("user", "Вопрос"),
        draft("user", "Уточнение"),
        draft("assistant", "", { reasoning: "думаю" }),
        draft("assistant", "Часть 1", { model: "gpt-4o" }),
        draft("assistant", "Часть 2", { reasoning: "ещё", model: null }),
      ]),
      NOW,
    );
    expect(result?.messages).toEqual([
      { role: "user", text: "Вопрос\n\nУточнение", images: [] },
      {
        role: "assistant",
        text: "Часть 1\n\nЧасть 2",
        reasoning: "думаю\n\nещё",
        status: "done",
        error: null,
        usage: null,
        model: "gpt-4o",
      },
    ]);
  });

  test("пустые сообщения выбрасываются, соседи после этого склеиваются", () => {
    const result = finish(
      base([draft("user", "Раз"), draft("assistant", "  "), draft("user", "Два")]),
      NOW,
    );
    expect(result?.messages).toEqual([{ role: "user", text: "Раз\n\nДва", images: [] }]);
  });

  test("NUL из любого текста удаляется — сервер его не примет", () => {
    const result = finish(
      base([draft("user", "a\u0000b"), draft("assistant", "c\u0000d", { reasoning: "e\u0000f" })]),
      NOW,
    );
    expect(result?.messages.map((m) => m.text)).toEqual(["ab", "cd"]);
    expect(result?.messages[1]).toMatchObject({ reasoning: "ef" });
  });

  test("без сообщений — null", () => {
    expect(finish(base([draft("assistant", "", { reasoning: "только мысли" })]), NOW)).toBeNull();
  });

  test("название: обрезка до 200 знаков и «Без названия»", () => {
    const long = finish(base([draft("user", "x")], { title: "я".repeat(250) }), NOW);
    expect(long?.title).toBe("я".repeat(200));
    expect(finish(base([draft("user", "x")], { title: "  " }), NOW)?.title).toBe("Без названия");
  });

  test("даты: исходные, одна по другой, иначе сейчас; изменение не раньше создания", () => {
    const one = finish(base([draft("user", "x")]), NOW);
    expect([one?.createdAt, one?.updatedAt]).toEqual([
      "2024-03-01T10:00:00.000Z",
      "2024-03-02T10:00:00.000Z",
    ]);
    const onlyCreated = finish(base([draft("user", "x")], { updated: null }), NOW);
    expect(onlyCreated?.updatedAt).toBe("2024-03-01T10:00:00.000Z");
    const onlyUpdated = finish(base([draft("user", "x")], { created: null }), NOW);
    expect(onlyUpdated?.createdAt).toBe("2024-03-02T10:00:00.000Z");
    const none = finish(base([draft("user", "x")], { created: null, updated: null }), NOW);
    expect([none?.createdAt, none?.updatedAt]).toEqual([NOW.toISOString(), NOW.toISOString()]);
    const backwards = finish(
      base([draft("user", "x")], { updated: new Date("2020-01-01T00:00:00Z") }),
      NOW,
    );
    expect(backwards?.updatedAt).toBe("2024-03-01T10:00:00.000Z");
  });
});
