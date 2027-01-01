import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent, streamChat } from "../../api/chat";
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

/** Начала отвечать и задумалась; отмену понимает так же, как настоящий стрим. */
const thinking: typeof streamChat = async function* (_body, signal) {
  yield { type: "content", text: "node.js верс" };
  await new Promise((_resolve, reject) => {
    const stop = () => {
      reject(new DOMException("Отменено", "AbortError"));
    };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop);
  });
};

const start = (signal: AbortSignal) =>
  askQueries({
    history: [user("Какая версия Node.js последняя?")],
    modelId: "slow",
    model: undefined,
    stream: thinking,
    signal,
    today: TODAY,
  });

describe("parseQueries", () => {
  it("лишние и повторные строки отброшены: сервер принимает четыре запроса", () => {
    expect(parseQueries("раз\nдва\nРаз\nтри\nчетыре\nпять")).toEqual([
      "раз",
      "два",
      "три",
      "четыре",
    ]);
  });

  it.each([
    ["postgresql 19 новости", ["postgresql 19 новости"]],
    ["1. курс евро\n2) euro rate", ["курс евро", "euro rate"]],
    ["- «погода Москва»\n* `weather moscow`", ["погода Москва", "weather moscow"]],
    ["Запрос: цена RTX 5070\n\nЗапрос 2: RTX 5070 price", ["цена RTX 5070", "RTX 5070 price"]],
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

  it("модель не ответила — уточнение ищется и вместе с прежним вопросом", async () => {
    const history = [user("Сколько стоит RTX 5070 Ti?"), answer("200 000 [1]."), user("А где?", 2)];
    expect((await ask(history, "")).queries).toEqual([
      "Сколько стоит RTX 5070 Ti? А где?",
      "А где?",
    ]);
  });

  describe("модель думает слишком долго", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("через 20 секунд ищется сам вопрос, а не обрывок", async () => {
      const queries = start(new AbortController().signal);
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(queries).resolves.toEqual(["Какая версия Node.js последняя?"]);
    });

    it("«Стоп» — отмена, а не поиск", async () => {
      const controller = new AbortController();
      const queries = start(controller.signal);
      controller.abort();
      await expect(queries).rejects.toThrow("Отменено");
    });
  });
});
