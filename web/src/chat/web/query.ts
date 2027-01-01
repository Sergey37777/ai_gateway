/** Запрос для поисковика по последнему вопросу: его составляет выбранная модель (этап 19). */

import type {
  ChatCompletionContentPart,
  ChatCompletionCreateParamsStreaming,
} from "openai/resources/chat/completions";
import type { streamChat } from "../../api/chat";
import type { UiModel } from "../../api/types";
import { quietEffort } from "../effort";
import type { ChatMessage } from "../state";
import { cut, day } from "./text";

/** Пределы сервера. */
const MAX_QUERIES = 2;
const MAX_QUERY = 200;
/** Сколько переписки видно: уточнению хватает нескольких последних сообщений. */
const CONTEXT_MESSAGES = 4;
const CONTEXT_CHARS = 1000;
const QUESTION_CHARS = 4000;
const ANSWER_TOKENS = 200;
/** Рассуждения тратят тот же предел. */
const THOUGHT_TOKENS = 3000;

const RULES = `Ты составляешь запрос для поисковика в интернете, чтобы ответить на последний вопрос пользователя. Сам на вопрос не отвечай.

Ответ — только текст запроса: одна строка, 2–8 слов, как пишут в поисковике, без кавычек и пояснений. Если вопрос про технику, программы или зарубежные события, добавь вторую строку — тот же запрос по-английски. Если вопрос уточняет прежний, подставь из переписки, о чём речь. Если нужны свежие сведения, добавь год или месяц. Имена частных людей, телефоны, почту, адреса и другие личные сведения в запрос не включай.`;

/** Строки ответа модели → запросы; негодные строки отброшены. */
export function parseQueries(text: string): string[] {
  const found: string[] = [];
  for (const line of text.split("\n")) {
    const query = line
      .trim()
      .replace(/^(?:[-*•]|\d{1,2}[.)])\s+/, "")
      .replace(/^(?:запрос|query)\s*\d*\s*:\s*/i, "")
      .replace(/^(["'«“`])(.*)["'»”`]$/, "$2")
      .trim();
    if (query === "" || query.length > MAX_QUERY || query.endsWith(":")) continue;
    if (!found.some((known) => known.toLowerCase() === query.toLowerCase())) found.push(query);
  }
  return found.slice(0, MAX_QUERIES);
}

export interface QueryJob {
  history: readonly ChatMessage[];
  modelId: string;
  model: UiModel | undefined;
  stream: typeof streamChat;
  signal: AbortSignal;
  today: Date;
}

function said(message: ChatMessage): string {
  return message.role === "user"
    ? `Пользователь: ${cut(message.text, CONTEXT_CHARS)}`
    : `Ассистент: ${cut(message.content, CONTEXT_CHARS)}`;
}

/** 1–2 запроса; модель ответила не тем — сам вопрос. */
export async function askQueries(job: QueryJob): Promise<string[]> {
  const question = job.history.at(-1);
  if (question?.role !== "user") throw new Error("Нет вопроса");
  const before = job.history.slice(0, -1).slice(-CONTEXT_MESSAGES).map(said);
  const talk = before.length === 0 ? "" : `Переписка:\n${before.join("\n")}\n\n`;
  const text = `Сегодня ${day(job.today)}\n\n${talk}Последний вопрос: ${cut(question.text, QUESTION_CHARS)}`;
  const parts: ChatCompletionContentPart[] = [
    { type: "text", text },
    ...question.images.map((image): ChatCompletionContentPart => ({
      type: "image_url",
      image_url: { url: image.dataUrl },
    })),
  ];
  const effort = job.model === undefined ? null : quietEffort(job.model);
  const body: ChatCompletionCreateParamsStreaming = {
    model: job.modelId,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.1,
    max_tokens: effort === "none" ? ANSWER_TOKENS : ANSWER_TOKENS + THOUGHT_TOKENS,
    ...(effort !== null && { reasoning_effort: effort }),
    messages: [
      { role: "system", content: RULES },
      { role: "user", content: question.images.length === 0 ? text : parts },
    ],
  };
  let reply = "";
  for await (const event of job.stream(body, job.signal)) {
    if (event.type === "content") reply += event.text;
  }
  const queries = parseQueries(reply);
  if (queries.length > 0) return queries;
  const own = cut(question.text.replace(/\s+/g, " ").trim(), MAX_QUERY).trim();
  if (own === "") throw new Error("Напишите, что найти в интернете");
  return [own];
}
