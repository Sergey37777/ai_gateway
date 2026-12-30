import { expect, test, vi } from "vitest";
import type { ChatEvent, streamChat } from "../api/chat";
import type { UiModel } from "../api/types";
import { isNotes, prepareContext, recordSystemPrompt } from "./request";

type Stream = typeof streamChat;

function answering(texts: string[], tokens = 10) {
  let index = 0;
  return vi.fn<Stream>(async function* (): AsyncGenerator<ChatEvent> {
    await Promise.resolve();
    const text = texts[index] ?? "";
    index += 1;
    if (text !== "") yield { type: "content", text };
    yield { type: "usage", usage: { prompt_tokens: 1, completion_tokens: tokens } };
  });
}

const LOCAL: UiModel = { id: "m", kind: "chat" };

function job(stream: Stream, lines: string[], budget: number, model = LOCAL) {
  const onPart = vi.fn<(part: number, count: number) => void>();
  const { signal } = new AbortController();
  return {
    onPart,
    run: () => prepareContext({ title: "Планёрка", lines, budget, model, stream, signal, onPart }),
  };
}

test("короткая запись — целиком, без запросов к модели", async () => {
  const stream = answering([]);
  const { run, onPart } = job(stream, ["[00:00] а", "[00:30] б"], 4000);
  expect(await run()).toBe("[00:00] а\n[00:30] б");
  expect(stream).not.toHaveBeenCalled();
  expect(onPart).not.toHaveBeenCalled();
});

test("длинная — заметки по частям по порядку", async () => {
  const stream = answering(["[00:00] первая", "[10:00] вторая"]);
  const { run, onPart } = job(stream, ["а".repeat(3000), "б".repeat(3000)], 4000);
  const context = await run();
  expect(isNotes(context)).toBe(true);
  expect(context).toContain("[00:00] первая\n[10:00] вторая");
  expect(onPart.mock.calls).toEqual([
    [1, 2],
    [2, 2],
  ]);
  const body = stream.mock.calls[1]?.[0];
  expect(body).toMatchObject({ model: "m", reasoning_effort: "none", max_tokens: 714 });
  expect(body?.messages[1]?.content).toBe("б".repeat(3000));
});

test("рассуждения не отключаются — слабейший уровень и запас токенов на них", async () => {
  const stream = answering(["x", "y"], 714);
  const lines = ["а".repeat(3000), "б".repeat(3000)];
  const model: UiModel = { id: "claude", kind: "chat", efforts: ["low", "high"] };
  expect(await job(stream, lines, 4000, model).run()).not.toContain("не поместились");
  expect(stream.mock.calls[0]?.[0]).toMatchObject({ reasoning_effort: "low", max_tokens: 4714 });
});

test("уровней у модели нет — поле не отправляется", async () => {
  const stream = answering(["x", "y"]);
  const lines = ["а".repeat(3000), "б".repeat(3000)];
  await job(stream, lines, 4000, { id: "gpt-4o", kind: "chat", efforts: [] }).run();
  expect(stream.mock.calls[0]?.[0]).not.toHaveProperty("reasoning_effort");
});

test("обрезанные заметки помечаются, пустой ответ — ошибка", async () => {
  const lines = ["а".repeat(3000), "б".repeat(3000)];
  expect(await job(answering(["x", "y"], 714), lines, 4000).run()).toContain("не поместились");
  await expect(job(answering(["x", ""]), lines, 4000).run()).rejects.toThrow("по части 2 из 2");
});

test("промпт различает расшифровку и заметки", () => {
  expect(recordSystemPrompt("Планёрка", "[00:00] а")).toContain("Расшифровка — реплики");
  expect(recordSystemPrompt("П", "Подробные заметки по записи (не дословно):\n\nа")).not.toContain(
    "Расшифровка — реплики",
  );
});
