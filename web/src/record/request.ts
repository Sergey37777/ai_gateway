/** Запросы к модели по записи: ответы на вопросы и заметки по частям длинной записи (этап 9). */

import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import type { streamChat } from "../api/chat";
import { ApiError } from "../api/errors";
import type { UiModel } from "../api/types";
import { quietEffort } from "../chat/effort";
import { buildRequest, type ChatSettings } from "../chat/request";
import type { ChatMessage } from "../chat/state";
import { CHARS_PER_TOKEN, splitLines } from "./context";

export const SUMMARY = "Составь конспект";
export const TASKS = "Выпиши решения и задачи";

/** С этой строки начинается контекст из заметок: по ней их отличают от расшифровки. */
const NOTES_HEAD = "Подробные заметки по записи (не дословно):";
/** Часть длинной записи: на такую модель пишет заметки, ничего не пропуская. */
const PART_CHARS = 24_000;
const NOTES_TOKENS = 3000;
/** Рассуждения тратят тот же предел токенов: без запаса на сами заметки могло бы не остаться. */
const THOUGHT_TOKENS = 4000;

// проверено на gemma4:12b: все таймкоды — из записи, вопрос не по теме — «в записи нет»
const RULES =
  "Отвечай по-русски и только по записи; если ответа в ней нет — так и скажи. Расшифровка сделана " +
  "автоматически: в словах и именах возможны ошибки, явные исправляй по смыслу. Важное " +
  "подтверждай таймкодом из записи в квадратных скобках, например [12:34]; каждый таймкод — в " +
  "своих скобках, придуманных не давай.\n\n" +
  "Если просят конспект: сначала 1–2 предложения, о чём запись; затем темы по порядку — заголовок " +
  "темы с таймкодом её начала и под ним главные мысли короткими пунктами. Если просят решения и " +
  "задачи: отдельно «Решения» и «Задачи»; у задачи — кто делает и срок, если они названы; не " +
  "выдавай обсуждение за решение, а если решений или задач нет — так и напиши.";

export function isNotes(context: string): boolean {
  return context.startsWith(NOTES_HEAD);
}

export function recordSystemPrompt(title: string, context: string): string {
  const intro = isNotes(context)
    ? ""
    : "Расшифровка — реплики с таймкодами и именами говорящих, если они известны:\n\n";
  return `Ты помогаешь разобраться в записи «${title}». ${RULES}\n\n${intro}${context}`;
}

export function buildRecordRequest(
  history: ChatMessage[],
  settings: ChatSettings,
  record: { title: string; context: string },
): ChatCompletionCreateParamsStreaming {
  return buildRequest(history, {
    ...settings,
    systemPrompt: recordSystemPrompt(record.title, record.context),
  });
}

export interface ContextJob {
  title: string;
  lines: readonly string[];
  /** Сколько знаков помещается в окно модели. */
  budget: number;
  model: UiModel;
  stream: typeof streamChat;
  signal: AbortSignal;
  /** Перед каждой частью длинной записи: номер с единицы и всего частей. */
  onPart: (part: number, count: number) => void;
}

/** Контекст для вопросов: расшифровка целиком, а длинная — заметками модели по частям. */
export async function prepareContext(job: ContextJob): Promise<string> {
  const whole = job.lines.join("\n");
  if (whole.length <= job.budget) return whole;
  const parts = splitLines(job.lines, Math.min(PART_CHARS, job.budget));
  const share = Math.floor(job.budget / parts.length);
  const maxTokens = Math.max(200, Math.min(NOTES_TOKENS, Math.floor(share / CHARS_PER_TOKEN)));
  const notes: string[] = [];
  for (const [index, part] of parts.entries()) {
    job.onPart(index + 1, parts.length);
    // oxlint-disable-next-line no-await-in-loop -- модель одна: части идут по очереди
    notes.push(await partNotes(job, part, index + 1, parts.length, maxTokens));
  }
  return `${NOTES_HEAD}\n\n${notes.join("\n")}`;
}

async function partNotes(
  job: ContextJob,
  part: string,
  number: number,
  count: number,
  maxTokens: number,
): Promise<string> {
  const effort = quietEffort(job.model);
  const limit = effort === "none" ? maxTokens : maxTokens + THOUGHT_TOKENS;
  const body: ChatCompletionCreateParamsStreaming = {
    model: job.model.id,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: limit,
    ...(effort !== null && { reasoning_effort: effort }),
    messages: [
      {
        role: "system",
        content:
          `Это часть ${String(number)} из ${String(count)} расшифровки записи «${job.title}». ` +
          "Составь по ней подробные заметки: их прочитает тот, кто самой записи не увидит. " +
          "Сохрани все темы по порядку, факты, имена, числа, сроки, решения, задачи и кто что " +
          "сказал. Каждая заметка — отдельная строка, начинается с таймкода из расшифровки в " +
          `квадратных скобках. Без вступления и выводов. Не длиннее ${String(maxTokens * 2)} знаков.`,
      },
      { role: "user", content: part },
    ],
  };
  let text = "";
  let used = 0;
  for await (const event of job.stream(body, job.signal)) {
    if (event.type === "content") text += event.text;
    if (event.type === "usage") used = event.usage.completion_tokens;
  }
  if (text.trim() === "") {
    throw new ApiError(
      `Модель не ответила по части ${String(number)} из ${String(count)} — попробуйте ещё раз`,
      null,
    );
  }
  // обрезанные заметки не выдаются за полные: модель скажет, что дальше не знает
  const cut = used >= limit ? "\n[заметки по концу этой части не поместились]" : "";
  return `${text.trim()}${cut}`;
}
