/** Поиск задач и решений в расшифровке: запрос к модели и разбор ответа (этап 17). */

import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";
import type { FoundAction } from "../api/actions";
import type { streamChat } from "../api/chat";
import { isRecord } from "../api/json";
import type { UiModel } from "../api/types";
import { quietEffort } from "../chat/effort";
import { contextBudget, DEFAULT_WINDOW, splitLines } from "../record/context";
import { similar } from "./similar";

/** Часть длинной записи — около получаса речи: в большей модель начинает пропускать. */
const PART_CHARS = 24_000;
const ANSWER_TOKENS = 4000;
/** Рассуждения тратят тот же предел. */
const THOUGHT_TOKENS = 4000;
/** Доля окна под запись: остальное — первый ответ, с которым модель её перечитывает. */
const PART_SHARE = 0.8;
/** Пределы сервера. */
const MAX_TEXT = 500;
const MAX_NOTE = 100;

// проверено на gemma4:12b на восьми настоящих встречах: ответственные и таймкоды — из расшифровки
const RULES = `Ты выписываешь договорённости из расшифровки встречи. Строки расшифровки: [таймкод] Имя: слова. Расшифровка сделана автоматически: явные ошибки в словах и именах исправляй по смыслу.

Задача — то, что конкретный человек пообещал или кому-то поручили сделать после встречи. Решение — то, о чём участники договорились окончательно. Не выписывай обсуждения, пожелания, вопросы, рассказ о сделанном и о том, как всё устроено сейчас. Сомневаешься — не выписывай. Одно и то же — один раз.

Ответ — только JSON-массив без пояснений, по порядку встречи:
[{"kind": "task", "text": "Прислать макеты главной", "owner": "Анна", "due": "до пятницы", "time": "12:34"}, {"kind": "decision", "text": "Запускаем без мобильной версии", "owner": null, "due": null, "time": "15:02"}]

text — коротко и понятно без расшифровки: задача начинается с глагола. owner — имя того, кто делает: в именительном падеже, а если он сам говорящий — точно как подписаны его реплики; не ясно кто — null. due — срок теми же словами, что прозвучали; не назван — null. time — таймкод строки, где об этом договорились. Ничего нет — [].`;

// с первого раза gemma4 пропускает до трети поручений, а такой же запрос ещё раз почти ничего не
// добавляет. Формулировка подобрана на восьми встречах: без слов о пропуске модель чаще отвечает []
const AGAIN = `В первом списке обычно пропущена часть договорённостей, чаще из начала и середины встречи. Перечитай расшифровку с первой строки до последней и выпиши те, которых в твоём списке ещё нет, — по тем же правилам и в том же виде. Если пропущенных действительно нет — [].`;

/** Модель ответила, но ответ не годится: остальные записи это не касается. */
export class ExtractError extends Error {
  override name = "ExtractError";
}

export interface RecordInfo {
  duration: number;
  /** Подписи говорящих. */
  names: readonly string[];
}

function seconds(value: unknown, duration: number): number | null {
  const time = typeof value === "string" ? /\d{1,3}(?::[0-5]\d){1,2}/.exec(value)?.[0] : undefined;
  if (time === undefined) return null;
  const at = time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  // дальше конца записи — выдумка модели
  return at > duration + 1 ? null : at;
}

function note(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return /^(null|none|нет|не (указан|назван|ясн)\S*|[-–—])$/i.test(text)
    ? ""
    : text.slice(0, MAX_NOTE);
}

/** «Анна (Катерина)», «анна» — подпись говорящего «Анна». */
function ownerName(value: unknown, names: readonly string[]): string {
  const owner = note(value);
  const bare = owner.replace(/\s*\([^)]*\)$/, "").toLowerCase();
  return names.find((name) => name.toLowerCase() === bare) ?? owner;
}

function readArray(text: string): unknown[] {
  // `[12:34]` в пояснениях до и после — не начало и не конец списка
  const start = Math.max(0, text.search(/\[\s*[{\]]/));
  for (let end = text.lastIndexOf("]"); end > start; end = text.lastIndexOf("]", end - 1)) {
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(value)) return value;
    } catch {
      // список кончается раньше
    }
  }
  throw new ExtractError("Модель ответила не списком — попробуйте ещё раз или другую модель");
}

export function parseFound(text: string, record: RecordInfo): FoundAction[] {
  return readArray(text).flatMap((value): FoundAction[] => {
    if (!isRecord(value) || typeof value["text"] !== "string") return [];
    const { kind } = value;
    const said = value["text"].trim().slice(0, MAX_TEXT);
    if ((kind !== "task" && kind !== "decision") || said === "") return [];
    const task = kind === "task";
    return [
      {
        kind,
        text: said,
        owner: task ? ownerName(value["owner"], record.names) : "",
        due: task ? note(value["due"]) : "",
        start: seconds(value["time"], record.duration),
      },
    ];
  });
}

export interface ExtractJob {
  record: RecordInfo;
  lines: readonly string[];
  /** Имена и термины проекта: по ним модель исправляет ошибки распознавания. */
  hint: string;
  model: UiModel;
  stream: typeof streamChat;
  signal: AbortSignal;
  /** Перед каждой частью: номер с единицы и всего частей. */
  onPart: (part: number, count: number) => void;
}

/** Задачи и решения записи по порядку; длинная читается по частям. */
export async function extractActions(job: ExtractJob): Promise<FoundAction[]> {
  const budget = contextBudget(job.model.context_length ?? DEFAULT_WINDOW);
  const parts = splitLines(job.lines, Math.min(PART_CHARS, Math.floor(budget * PART_SHARE)));
  const found: FoundAction[] = [];
  for (const [index, part] of parts.entries()) {
    job.onPart(index + 1, parts.length);
    // oxlint-disable-next-line no-await-in-loop -- модель одна: части идут по очереди
    for (const item of await readPart(job, part, budget)) {
      if (!found.some((known) => similar(known.text, item.text))) found.push(item);
    }
  }
  return found;
}

/** Найденное в части; местная модель перечитывает её: с первого раза она находит не всё. */
async function readPart(job: ExtractJob, part: string, budget: number): Promise<FoundAction[]> {
  const first = await ask(job, [{ role: "user", content: part }]);
  const found = parseFound(first, job.record);
  // облачной — второй раз платить; не поместится в окно — Ollama молча отбросит начало записи
  if (job.model.cloud === true || part.length + first.length > budget) return found;
  try {
    const missed = await ask(job, [
      { role: "user", content: part },
      { role: "assistant", content: first },
      { role: "user", content: AGAIN },
    ]);
    return [...found, ...parseFound(missed, job.record)];
  } catch (error) {
    if (error instanceof ExtractError) return found;
    throw error;
  }
}

async function ask(
  job: ExtractJob,
  messages: ChatCompletionCreateParamsStreaming["messages"],
): Promise<string> {
  const effort = quietEffort(job.model);
  const limit = effort === "none" ? ANSWER_TOKENS : ANSWER_TOKENS + THOUGHT_TOKENS;
  const terms = job.hint === "" ? "" : `\n\nИмена и термины проекта: ${job.hint}`;
  const body: ChatCompletionCreateParamsStreaming = {
    model: job.model.id,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0.1,
    max_tokens: limit,
    ...(effort !== null && { reasoning_effort: effort }),
    messages: [{ role: "system", content: `${RULES}${terms}` }, ...messages],
  };
  let text = "";
  let used = 0;
  for await (const event of job.stream(body, job.signal)) {
    if (event.type === "content") text += event.text;
    if (event.type === "usage") used = event.usage.completion_tokens;
  }
  if (used >= limit) {
    throw new ExtractError("Ответ модели не поместился целиком — попробуйте другую модель");
  }
  return text;
}
