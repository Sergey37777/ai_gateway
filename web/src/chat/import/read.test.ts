import { strToU8, zipSync } from "fflate";
import { describe, expect, test } from "vitest";
import { MAX_EXPORT_MB, parseExport, readExport } from "./read";
import { claudeConversation, gptSimple } from "./testExports";

const NOW = new Date("2026-11-30T12:00:00Z");
const NOT_EXPORT = "Не похоже на экспорт ChatGPT или Claude";

const json = (value: unknown) => strToU8(JSON.stringify(value));

function file(name: string, data: Uint8Array): File {
  return new File([new Uint8Array(data)], name);
}

describe("parseExport", () => {
  test("определяет формат и склеивает несколько файлов", () => {
    const result = parseExport(
      [[gptSimple(["Раз"], { id: "a" })], [gptSimple(["Два"], { id: "b" })]],
      NOW,
    );
    expect(result.ok && result.source).toBe("chatgpt");
    expect(result.ok && result.parsed.conversations.map((c) => c.id)).toEqual(["a", "b"]);
    const claude = parseExport([[claudeConversation([{ sender: "human", text: "x" }])]], NOW);
    expect(claude.ok && claude.source).toBe("claude");
  });

  test("чужой JSON — понятная ошибка", () => {
    for (const value of [{ title: "doc" }, [1, 2, 3], [], [{ a: 1 }]]) {
      expect(parseExport([value], NOW)).toEqual({ ok: false, message: NOT_EXPORT });
    }
  });
});

describe("readExport", () => {
  test("conversations.json отдельно", async () => {
    const result = await readExport(file("conversations.json", json([gptSimple(["Привет"])])), NOW);
    expect(result.ok && result.parsed.conversations).toHaveLength(1);
  });

  test("zip: conversations.json во вложенной папке, картинки не мешают", async () => {
    const zip = zipSync({
      "export/conversations.json": json([claudeConversation([{ sender: "human", text: "x" }])]),
      "export/users.json": json([{ uuid: "u" }]),
      "export/file-abc-cat.png": new Uint8Array([1, 2, 3]),
      "__MACOSX/export/._conversations.json": strToU8("мусор"),
    });
    const result = await readExport(file("data.zip", zip), NOW);
    expect(result.ok && result.source).toBe("claude");
  });

  test("zip: несколько conversations-NNN.json", async () => {
    const zip = zipSync({
      "conversations-001.json": json([gptSimple(["Два"], { id: "b" })]),
      "conversations-000.json": json([gptSimple(["Раз"], { id: "a" })]),
    });
    const result = await readExport(file("export.zip", zip), NOW);
    expect(result.ok && result.parsed.conversations.map((c) => c.id)).toEqual(["a", "b"]);
  });

  test("zip без conversations.json", async () => {
    const zip = zipSync({ "chat.html": strToU8("<html>") });
    expect(await readExport(file("export.zip", zip), NOW)).toEqual({
      ok: false,
      message: "В архиве нет conversations.json",
    });
  });

  test("битый архив, не JSON, неподдерживаемое расширение", async () => {
    expect(await readExport(file("x.zip", strToU8("PK\u0003\u0004мусор")), NOW)).toEqual({
      ok: false,
      message: "Не удалось распаковать архив",
    });
    expect(await readExport(file("x.json", strToU8("{не json")), NOW)).toEqual({
      ok: false,
      message: NOT_EXPORT,
    });
    expect(await readExport(file("x.txt", strToU8("[]")), NOW)).toEqual({
      ok: false,
      message: "Выберите conversations.json или zip-архив экспорта",
    });
  });

  test("файл больше лимита", async () => {
    const big = file("conversations.json", new Uint8Array(1));
    Object.defineProperty(big, "size", { value: MAX_EXPORT_MB * 1024 * 1024 + 1 });
    expect(await readExport(big, NOW)).toEqual({
      ok: false,
      message: `Файл больше ${String(MAX_EXPORT_MB)} МБ`,
    });
  });
});
