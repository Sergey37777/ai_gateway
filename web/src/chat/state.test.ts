import { expect, test } from "vitest";
import {
  chatReducer,
  historyBefore,
  initialChatState,
  type AssistantMessage,
  type ChatAction,
  type ChatState,
} from "./state";

function run(...actions: ChatAction[]): ChatState {
  return actions.reduce(chatReducer, initialChatState);
}

function last(state: ChatState): AssistantMessage {
  const message = state.messages.at(-1);
  if (message?.role !== "assistant") throw new Error("последнее сообщение — не ответ");
  return message;
}

/** Диалог из двух пар «вопрос — ответ». */
function twoTurns(): ChatState {
  let s = run({ type: "send", text: "раз", images: [] });
  s = chatReducer(s, { type: "started", id: last(s).id });
  s = chatReducer(s, { type: "delta", id: last(s).id, content: "ответ 1" });
  s = chatReducer(s, { type: "finish", id: last(s).id });
  s = chatReducer(s, { type: "send", text: "два", images: [] });
  s = chatReducer(s, { type: "started", id: last(s).id });
  s = chatReducer(s, { type: "delta", id: last(s).id, content: "ответ 2" });
  return chatReducer(s, { type: "finish", id: last(s).id });
}

test("send добавляет вопрос и пустой ответ, ставит pending", () => {
  const s = run({ type: "send", text: "привет", images: [] });
  expect(s.messages).toHaveLength(2);
  expect(s.messages[0]).toMatchObject({ role: "user", text: "привет" });
  expect(last(s)).toMatchObject({ content: "", reasoning: "", status: "streaming" });
  expect(s.pending).toBe(last(s).id);
  expect(s.streamingId).toBe(last(s).id);
  const started = chatReducer(s, { type: "started", id: last(s).id });
  expect(started.pending).toBeNull();
  expect(started.streamingId).toBe(last(s).id);
});

test("дельты копятся, usage и finish", () => {
  let s = run({ type: "send", text: "?", images: [] });
  const id = last(s).id;
  s = chatReducer(s, { type: "delta", id, reasoning: "ду" });
  s = chatReducer(s, { type: "delta", id, reasoning: "маю" });
  s = chatReducer(s, { type: "delta", id, content: "Отв" });
  s = chatReducer(s, { type: "delta", id, content: "ет" });
  s = chatReducer(s, { type: "usage", id, usage: { prompt_tokens: 5, completion_tokens: 7 } });
  s = chatReducer(s, { type: "finish", id });
  expect(last(s)).toMatchObject({
    content: "Ответ",
    reasoning: "думаю",
    status: "done",
    usage: { prompt_tokens: 5, completion_tokens: 7 },
  });
  expect(s.streamingId).toBeNull();
});

test("fail и stop", () => {
  let s = run({ type: "send", text: "?", images: [] });
  s = chatReducer(s, { type: "fail", id: last(s).id, message: "упало" });
  expect(last(s)).toMatchObject({ status: "error", error: "упало" });
  expect(s.streamingId).toBeNull();
  s = chatReducer(s, { type: "send", text: "ещё", images: [] });
  s = chatReducer(s, { type: "delta", id: last(s).id, content: "част" });
  s = chatReducer(s, { type: "stop", id: last(s).id });
  expect(last(s)).toMatchObject({ status: "stopped", content: "част" });
  expect(s.streamingId).toBeNull();
  expect(s.pending).toBeNull();
});

test("edit первого сообщения отбрасывает хвост и начинает новый ответ", () => {
  const s0 = twoTurns();
  expect(s0.messages).toHaveLength(4);
  const firstId = s0.messages[0]?.id ?? -1;
  const s = chatReducer(s0, { type: "edit", id: firstId, text: "раз, исправлено" });
  expect(s.messages).toHaveLength(2);
  expect(s.messages[0]).toMatchObject({ role: "user", text: "раз, исправлено" });
  expect(last(s).status).toBe("streaming");
  expect(s.pending).toBe(last(s).id);
});

test("regenerate заменяет последний ответ", () => {
  const s0 = twoTurns();
  const oldId = last(s0).id;
  const s = chatReducer(s0, { type: "regenerate" });
  expect(s.messages).toHaveLength(4);
  expect(last(s).id).not.toBe(oldId);
  expect(last(s)).toMatchObject({ content: "", status: "streaming" });
  expect(s.pending).toBe(last(s).id);
});

test("delta после clear и после stop игнорируется", () => {
  let s = run({ type: "send", text: "?", images: [] });
  const id = last(s).id;
  s = chatReducer(s, { type: "stop", id });
  s = chatReducer(s, { type: "delta", id, content: "поздно" });
  expect(last(s).content).toBe("");
  s = chatReducer(s, { type: "clear" });
  const afterClear = chatReducer(s, { type: "delta", id, content: "поздно" });
  expect(afterClear.messages).toEqual([]);
  expect(chatReducer(afterClear, { type: "finish", id })).toEqual(afterClear);
});

test("send/edit/regenerate во время стрима игнорируются", () => {
  const s = run({ type: "send", text: "?", images: [] });
  expect(chatReducer(s, { type: "send", text: "ещё", images: [] })).toBe(s);
  expect(chatReducer(s, { type: "regenerate" })).toBe(s);
  expect(chatReducer(s, { type: "edit", id: s.messages[0]?.id ?? -1, text: "x" })).toBe(s);
});

test("historyBefore — сообщения до ответа", () => {
  const s = twoTurns();
  const answerId = last(s).id;
  expect(historyBefore(s, answerId).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
});

test("id не повторяются после clear", () => {
  const s = chatReducer(twoTurns(), { type: "clear" });
  const next = chatReducer(s, { type: "send", text: "x", images: [] });
  expect(next.messages[0]?.id).toBeGreaterThanOrEqual(4);
});

test("load заменяет сообщения и сбрасывает стрим, id продолжаются", () => {
  const streaming = run({ type: "send", text: "раз", images: [] });
  const loaded = chatReducer(streaming, {
    type: "load",
    messages: [{ id: 0, role: "user", text: "сохранённый", images: [] }],
  });
  expect(loaded.messages).toHaveLength(1);
  expect(loaded.messages[0]).toMatchObject({ text: "сохранённый" });
  expect(loaded.messages[0]?.id).toBeGreaterThanOrEqual(streaming.nextId);
  expect(loaded.streamingId).toBeNull();
  expect(loaded.pending).toBeNull();
  expect(loaded.nextId).toBeGreaterThan(loaded.messages[0]?.id ?? Infinity);
});

test("finish / stop / fail записывают модель ответа", () => {
  let s = run({ type: "send", text: "раз", images: [] });
  expect(last(s).model).toBeNull();
  s = chatReducer(s, { type: "finish", id: last(s).id, model: "qwen3-0.6b" });
  expect(last(s).model).toBe("qwen3-0.6b");
  s = chatReducer(s, { type: "regenerate" });
  s = chatReducer(s, { type: "stop", id: last(s).id, model: "m2" });
  expect(last(s)).toMatchObject({ status: "stopped", model: "m2" });
  s = chatReducer(s, { type: "regenerate" });
  s = chatReducer(s, { type: "fail", id: last(s).id, message: "x", model: "m3" });
  expect(last(s)).toMatchObject({ status: "error", model: "m3" });
});

/** Тексты показанной ветки. */
function texts(state: ChatState): string[] {
  return state.messages.map((m) => (m.role === "user" ? m.text : m.content));
}

function answered(state: ChatState, content: string): ChatState {
  const id = last(state).id;
  return chatReducer(chatReducer(state, { type: "delta", id, content }), { type: "finish", id });
}

function at(state: ChatState, index: number) {
  const message = state.messages[index];
  if (message === undefined) throw new Error(`нет сообщения ${String(index)}`);
  return message;
}

function step(state: ChatState, index: number, by: number): ChatState {
  return chatReducer(state, { type: "variant", id: at(state, index).id, step: by });
}

test("правка вопроса ничего не стирает: прежнее продолжение — другой вариант", () => {
  let s = twoTurns();
  s = answered(chatReducer(s, { type: "edit", id: at(s, 0).id, text: "раз-2" }), "ответ 1-2");
  expect(texts(s)).toEqual(["раз-2", "ответ 1-2"]);
  expect(at(s, 0).variants).toMatchObject({ index: 1 });

  s = step(s, 0, -1);
  expect(texts(s)).toEqual(["раз", "ответ 1", "два", "ответ 2"]);
  expect(at(s, 0).variants).toMatchObject({ index: 0 });
  expect(texts(step(s, 0, 1))).toEqual(["раз-2", "ответ 1-2"]);
});

test("варианты идут по порядку появления, за край не выйти", () => {
  let s = twoTurns();
  s = answered(chatReducer(s, { type: "regenerate" }), "ответ 2-2");
  s = step(s, 3, -1);
  // новый вариант — последний, даже если показан был первый
  s = answered(chatReducer(s, { type: "regenerate" }), "ответ 2-3");
  expect(at(s, 3).variants).toMatchObject({ index: 2 });
  const seen = [last(s).content];
  for (let i = 0; i < 2; i += 1) {
    s = step(s, 3, -1);
    seen.push(last(s).content);
  }
  expect(seen).toEqual(["ответ 2-3", "ответ 2-2", "ответ 2"]);
  expect(step(s, 3, -1)).toBe(s);
});

test("варианты внутри скрытой ветки сохраняются", () => {
  let s = twoTurns();
  s = answered(chatReducer(s, { type: "regenerate" }), "ответ 2-2");
  s = answered(chatReducer(s, { type: "edit", id: at(s, 0).id, text: "иначе" }), "иной ответ");
  s = step(s, 0, -1);
  expect(texts(s)).toEqual(["раз", "ответ 1", "два", "ответ 2-2"]);
  expect(texts(step(s, 3, -1))).toEqual(["раз", "ответ 1", "два", "ответ 2"]);
});

test("пустой ответ с ошибкой при повторе вариантом не становится", () => {
  let s = run({ type: "send", text: "?", images: [] });
  s = chatReducer(s, { type: "fail", id: last(s).id, message: "нет связи" });
  s = answered(chatReducer(s, { type: "regenerate" }), "ответ");
  expect(at(s, 1).variants).toBeUndefined();

  // готовый ответ пережил неудачный повтор, а сама неудача — нет
  s = chatReducer(s, { type: "regenerate" });
  s = chatReducer(s, { type: "fail", id: last(s).id, message: "нет связи" });
  expect(at(s, 1).variants).toMatchObject({ index: 1 });
  s = answered(chatReducer(s, { type: "regenerate" }), "ответ 2");
  expect(at(s, 1).variants?.others).toHaveLength(1);
  expect(last(step(s, 1, -1)).content).toBe("ответ");
});

test("во время ответа варианты не переключаются; id после переключения — новые", () => {
  let s = twoTurns();
  s = chatReducer(s, { type: "regenerate" });
  expect(step(s, 3, -1)).toBe(s);
  s = answered(s, "ответ 2-2");
  const ids = new Set(s.messages.map((m) => m.id));
  const shown = step(s, 3, -1);
  expect(ids.has(last(shown).id)).toBe(false);
});
