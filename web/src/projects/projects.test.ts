import { expect, test } from "vitest";
import { buildRequest } from "../chat/request";
import { combineHint } from "./hint";
import { withInstructions } from "./instructions";
import { moved } from "./state";
import { project } from "./fixtures";

test("термины проекта дополняют свою подсказку без повторов", () => {
  expect(combineHint("Анна, Kafka", "Пётр, анна\nФигма")).toEqual({
    text: "Анна, Kafka, Пётр, Фигма",
    added: ["Пётр", "Фигма"],
    dropped: 0,
  });
  expect(combineHint("  ", "Пётр, , Фигма").text).toBe("Пётр, Фигма");
  expect(combineHint("Анна", "")).toEqual({ text: "Анна", added: [], dropped: 0 });
});

test("не поместившиеся термины отбрасываются целиком", () => {
  const long = "я".repeat(390);
  const { text, added, dropped } = combineHint(long, "Кубернетес, Аня, Прометей");
  expect(text).toBe(`${long}, Аня`);
  expect(added).toEqual(["Аня"]);
  expect(dropped).toBe(2);
});

const SETTINGS = {
  model: "m",
  systemPrompt: "",
  temperature: null,
  maxTokens: null,
  reasoningEffort: null,
};
const ASK = { id: 1, role: "user" as const, text: "Привет", images: [] };

test("указания проекта — в начале системного сообщения", () => {
  const body = buildRequest([ASK], { ...SETTINGS, systemPrompt: "Правила записи" });
  const { messages } = withInstructions(body, "Отвечай коротко");
  expect(messages).toHaveLength(2);
  expect(messages[0]).toEqual({
    role: "system",
    content: "Указания пользователя для этого проекта:\nОтвечай коротко\n\nПравила записи",
  });
});

test("без системного сообщения оно появляется, без указаний запрос не меняется", () => {
  const body = buildRequest([ASK], SETTINGS);
  expect(withInstructions(body, "Отвечай коротко").messages.map((m) => m.role)).toEqual([
    "system",
    "user",
  ]);
  expect(withInstructions(body, " ")).toBe(body);
});

test("материал переходит из проекта в проект", () => {
  const item = { kind: "document" as const, id: "d1" };
  const other = { kind: "transcription" as const, id: "r1" };
  const before = [project({ items: [item, other] }), project({ id: "p2" })];
  expect(moved(before, [item], "p2").map((p) => p.items)).toEqual([[other], [item]]);
  expect(moved(before, [item], null).map((p) => p.items)).toEqual([[other], []]);
});
