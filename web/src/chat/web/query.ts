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
const MAX_QUERIES = 4;
const MAX_QUERY = 200;
/** Сколько переписки видно: уточнению хватает нескольких последних сообщений. */
const CONTEXT_MESSAGES = 4;
const CONTEXT_CHARS = 1000;
const QUESTION_CHARS = 4000;
const ANSWER_TOKENS = 300;
/** Рассуждения тратят тот же предел. */
const THOUGHT_TOKENS = 3000;
/** Модель, у которой рассуждения не выключить, думает над запросом до минуты: дольше не ждём. */
const WAIT_MS = 20_000;

const RULES = `Ты составляешь запросы для поисковика в интернете, чтобы ответить на последний вопрос пользователя. Сам на вопрос не отвечай.

Ответ — только запросы, от двух до четырёх, каждый с новой строки: 2–8 слов, как пишут в поисковике, без кавычек и пояснений. Запросы должны отличаться: разные слова или разные стороны вопроса. Хотя бы один — на языке вопроса и хотя бы один — по-английски, кроме вопросов о местном: городские события, российские законы, магазины, расписания. Если вопрос уточняет прежний, подставь из переписки, о чём речь. Если нужны свежие сведения, добавь год или месяц. Имена частных людей, телефоны, почту, адреса и другие личные сведения в запрос не включай.`;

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

/** Ответ модели; не успела — пусто. */
async function replyInTime(
  job: QueryJob,
  body: ChatCompletionCreateParamsStreaming,
): Promise<string> {
  const limit = new AbortController();
  const timer = setTimeout(() => {
    limit.abort();
  }, WAIT_MS);
  let reply = "";
  try {
    for await (const event of job.stream(body, AbortSignal.any([job.signal, limit.signal]))) {
      if (event.type === "content") reply += event.text;
    }
  } catch (error) {
    // «Стоп» и ошибки модели — дальше, как обычно
    if (!limit.signal.aborted || job.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
  }
  return limit.signal.aborted ? "" : reply;
}

/** Запросы без помощи модели: вопрос, а у уточнения — ещё и вместе с прежним, иначе тема потеряна. */
function ownQueries(history: readonly ChatMessage[]): string[] {
  const asked = history.flatMap((m) =>
    m.role === "user" ? [m.text.replace(/\s+/g, " ").trim()] : [],
  );
  const question = cut(asked.at(-1) ?? "", MAX_QUERY).trim();
  if (question === "") return [];
  const both = `${asked.at(-2) ?? ""} ${question}`.trim();
  return both === question || both.length > MAX_QUERY ? [question] : [both, question];
}

/** До четырёх запросов; модель ответила не тем или не успела — сам вопрос. */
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
  const queries = parseQueries(await replyInTime(job, body));
  if (queries.length > 0) return queries;
  const own = ownQueries(job.history);
  if (own.length === 0) throw new Error("Напишите, что найти в интернете");
  return own;
}
