import { expect, test, vi } from "vitest";
import type { streamChat } from "../api/chat";
import { extractActions, ExtractError, parseFound } from "./extract";

const RECORD = { duration: 900, names: ["Анна", "Пётр"] };

function item(change: Record<string, unknown> = {}) {
  return {
    kind: "task",
    text: "Прислать макеты",
    owner: "Анна",
    due: null,
    time: "12:34",
    ...change,
  };
}

test("ответ читается в любом обрамлении", () => {
  const found = [{ kind: "task", text: "Прислать макеты", owner: "Анна", due: "", start: 754 }];
  const json = JSON.stringify([item()]);
  for (const text of [
    json,
    `Вот [12:34] список:\n\`\`\`json\n${json}\n\`\`\``,
    `{"items": ${json}}`,
    `${json}\nСм. [12:34].`,
  ]) {
    expect(parseFound(text, RECORD)).toEqual(found);
  }
  expect(parseFound("```json\n[]\n```", RECORD)).toEqual([]);
});

test("лишнее и выдуманное отбрасывается", () => {
  const text = JSON.stringify([
    item({ owner: "Анна (Катерина)", due: "до пятницы" }),
    item({ owner: "null", time: "59:00" }),
    item({ owner: "анна", time: "[1:02]" }),
    item({ kind: "decision", owner: "Анна" }),
    item({ kind: "idea" }),
    item({ text: "  " }),
    "мусор",
  ]);
  expect(
    parseFound(text, RECORD).map(({ kind, owner, due, start }) => [kind, owner, due, start]),
  ).toEqual([
    ["task", "Анна", "до пятницы", 754],
    ["task", "", "", null],
    ["task", "Анна", "", 62],
    ["decision", "", "", 754],
  ]);
  const [long] = parseFound(JSON.stringify([item({ text: "а".repeat(900) })]), RECORD);
  expect(long?.text).toHaveLength(500);
});

test("ответ не по форме — ошибка, а не «задач нет»", () => {
  for (const text of ["", "Задач нет", '[{"kind": "task", "text": "Прис']) {
    expect(() => parseFound(text, RECORD)).toThrow(ExtractError);
  }
});

function model(answers: string[], tokens = 10) {
  let call = 0;
  return vi.fn<typeof streamChat>(async function* () {
    const text = answers[call++] ?? "[]";
    await Promise.resolve();
    yield { type: "content", text };
    yield { type: "usage", usage: { prompt_tokens: 1, completion_tokens: tokens } };
  });
}

const JOB = {
  record: RECORD,
  lines: ["[00:01] Анна: Пришлю макеты"],
  hint: "",
  model: { id: "gemma", kind: "chat", context_length: 32_768, efforts: ["none", "medium"] },
  signal: new AbortController().signal,
  onPart: () => undefined,
} as const;

test("запрос: без рассуждений, с терминами проекта", async () => {
  const stream = model([JSON.stringify([item()])]);
  const found = await extractActions({ ...JOB, stream, hint: "Фигма, Анна Ким" });
  expect(found).toHaveLength(1);
  const body = stream.mock.calls[0]?.[0];
  expect(body).toMatchObject({ model: "gemma", reasoning_effort: "none" });
  expect(JSON.stringify(body?.messages)).toContain("Фигма, Анна Ким");
  expect(body?.messages.at(-1)?.content).toBe("[00:01] Анна: Пришлю макеты");
});

test("модель перечитывает часть и добавляет пропущенное", async () => {
  const stream = model([
    JSON.stringify([item()]),
    JSON.stringify([item({ text: "Прислать макеты." }), item({ text: "Позвонить Петру" })]),
  ]);
  const found = await extractActions({ ...JOB, stream });
  expect(found.map((i) => i.text)).toEqual(["Прислать макеты", "Позвонить Петру"]);
  // второй вопрос — продолжение первого: модель видит запись и свой список
  const messages = stream.mock.calls[1]?.[0].messages;
  expect(messages?.map(({ role }) => role)).toEqual(["system", "user", "assistant", "user"]);
  expect(messages?.[2]?.content).toBe(JSON.stringify([item()]));
});

test("негодный второй ответ не отнимает найденного в первом", async () => {
  const stream = model([JSON.stringify([item()]), "Больше ничего нет"]);
  await expect(extractActions({ ...JOB, stream })).resolves.toHaveLength(1);
});

test("облачная модель читает один раз: второй проход стоил бы денег", async () => {
  const stream = model([JSON.stringify([item()])]);
  await extractActions({ ...JOB, stream, model: { ...JOB.model, cloud: true } });
  expect(stream).toHaveBeenCalledTimes(1);
});

test("перечитывание не помещается в окно — остаётся первый ответ", async () => {
  // Ollama молча отбросила бы начало записи
  const long = JSON.stringify([item({ owner: "я".repeat(9000) })]);
  const stream = model([long]);
  const small = { ...JOB.model, context_length: 8192 };
  await expect(extractActions({ ...JOB, stream, model: small })).resolves.toHaveLength(1);
  expect(stream).toHaveBeenCalledTimes(1);
});

test("длинная запись читается по частям, повторы на стыке убираются", async () => {
  const line = `[00:01] Анна: ${"слово ".repeat(150)}`;
  const stream = model([
    JSON.stringify([item()]),
    "[]",
    JSON.stringify([item({ text: "Прислать макеты." }), item({ text: "Позвонить Петру" })]),
  ]);
  const parts: string[] = [];
  const found = await extractActions({
    ...JOB,
    stream,
    lines: Array.from({ length: 40 }, () => line),
    onPart: (part, count) => parts.push(`${String(part)}/${String(count)}`),
  });
  expect(parts).toEqual(["1/2", "2/2"]);
  expect(found.map((i) => i.text)).toEqual(["Прислать макеты", "Позвонить Петру"]);
});

test("ответ, упёршийся в предел, не выдаётся за полный", async () => {
  const stream = model([JSON.stringify([item()])], 1_000_000);
  await expect(extractActions({ ...JOB, stream })).rejects.toThrow(ExtractError);
});
