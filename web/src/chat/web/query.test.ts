import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { describe, expect, it } from "vitest";
import type { ChatEvent } from "../../api/chat";
import type { UiModel } from "../../api/types";
import type { ChatMessage } from "../state";
import { askQueries, parseQueries } from "./query";

const TODAY = new Date(2027, 0, 1);
const LOCAL: UiModel = { id: "gemma", kind: "chat", efforts: ["none", "medium"] };

const user = (text: string, id = 0): ChatMessage => ({ id, role: "user", text, images: [] });
const answer = (content: string, id = 1): ChatMessage => ({
  id,
  role: "assistant",
  content,
  reasoning: "СЕКРЕТНЫЕ МЫСЛИ",
  status: "done",
  usage: null,
  error: null,
  model: "gemma",
});

async function ask(history: ChatMessage[], reply: string, model: UiModel = LOCAL) {
  const bodies: ChatCompletionCreateParamsStreaming[] = [];
  async function* stream(body: ChatCompletionCreateParamsStreaming): AsyncGenerator<ChatEvent> {
    bodies.push(body);
    await Promise.resolve();
    yield { type: "reasoning", text: "думаю" };
    yield { type: "content", text: reply };
  }
  const { signal } = new AbortController();
  const queries = await askQueries({
    history,
    modelId: model.id,
    model,
    stream,
    signal,
    today: TODAY,
  });
  return { queries, body: bodies[0], sent: JSON.stringify(bodies[0]) };
}

describe("parseQueries", () => {
  it.each([
    ["postgresql 19 новости", ["postgresql 19 новости"]],
    ["1. курс евро\n2) euro rate", ["курс евро", "euro rate"]],
    ["- «погода Москва»\n* `weather moscow`", ["погода Москва", "weather moscow"]],
    ["Запрос: цена RTX 5070\n\nЗапрос 2: RTX 5070 price", ["цена RTX 5070", "RTX 5070 price"]],
    ["один\nдва\nтри", ["один", "два"]],
    ["один\nОдин", ["один"]],
    ["Вот запросы:\nкурс евро", ["курс евро"]],
    ["2027 год праздники", ["2027 год праздники"]],
    ['site:postgresql.org "release 19"', ['site:postgresql.org "release 19"']],
    ["", []],
    ["слово ".repeat(60), []],
  ])("%j", (text, expected) => {
    expect(parseQueries(text)).toEqual(expected);
  });
});

describe("askQueries", () => {
  it("уточнение: модель видит переписку и сегодняшнюю дату, но не размышления", async () => {
    const history = [
      user("Сколько стоит RTX 5070?"),
      answer("Около 60 000 [1]."),
      user("А Ti?", 2),
    ];
    const { queries, body, sent } = await ask(history, "RTX 5070 Ti цена");
    expect(queries).toEqual(["RTX 5070 Ti цена"]);
    expect(sent).toContain("RTX 5070?");
    expect(sent).toContain("А Ti?");
    expect(sent).toContain("1 января 2027");
    expect(sent).not.toContain("СЕКРЕТНЫЕ");
    expect(body?.model).toBe("gemma");
    expect(body?.reasoning_effort).toBe("none");
  });

  it("негодный ответ — ищется сам вопрос, не длиннее 200 знаков", async () => {
    expect((await ask([user("  Что\nнового?  ")], "")).queries).toEqual(["Что нового?"]);
    const long = await ask([user("слово 🙂 ".repeat(60))], "");
    expect(long.queries[0]?.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(long.queries)).not.toMatch(/\\ud8/i);
  });

  it("длинная переписка обрезается, картинка вопроса — с ним", async () => {
    const image = { name: "a.png", dataUrl: "data:image/png;base64,AAAA" };
    const question: ChatMessage = { id: 9, role: "user", text: "Что это?", images: [image] };
    const old = Array.from({ length: 30 }, (_, i) => user(`старое ${String(i)} `.repeat(500), i));
    const { sent } = await ask([...old, question], "что это");
    expect(sent.length).toBeLessThan(12_000);
    expect(sent).toContain("base64,AAAA");
  });

  it("вопроса словами нет и модель не ответила — понятная ошибка", async () => {
    const question: ChatMessage = { id: 0, role: "user", text: "", images: [] };
    await expect(ask([question], "")).rejects.toThrow("Напишите");
  });
});
