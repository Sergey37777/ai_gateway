/** Клиент истории распознаваний `/api/transcriptions…` (собственный API шлюза). */

import { request } from "./http";
import { isRecord } from "./json";
import { parseSegment, parseSpeakers, parseTranscription } from "./transcribe";
import type {
  DiarizationState,
  DiarizationStatus,
  EditTarget,
  JobStatus,
  Segment,
  SpeakerData,
  Transcription,
  TranscriptionJob,
  TranscriptionPage,
} from "./types";
import { xhrUpload, type UploadHooks, type XhrLike } from "./xhr";

const BASE = "/api/transcriptions";
const STATUSES: readonly JobStatus[] = ["queued", "running", "done", "failed", "cancelled"];

function isStatus(value: unknown): value is JobStatus {
  return STATUSES.some((s) => s === value);
}

function stringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function numberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === "number";
}

function parseError(value: unknown): TranscriptionJob["error"] | undefined {
  if (value === null) return null;
  if (
    isRecord(value) &&
    typeof value["code"] === "string" &&
    typeof value["message"] === "string"
  ) {
    return { code: value["code"], message: value["message"] };
  }
  return undefined;
}

const DIARIZATION_STATUSES: readonly DiarizationStatus[] = ["queued", "running", "done", "failed"];

function isDiarizationStatus(value: unknown): value is DiarizationStatus {
  return DIARIZATION_STATUSES.some((s) => s === value);
}

/** Поле `diarization`; нет поля (шлюз до этапа 7) — `null`, некорректное — `undefined`. */
function parseDiarization(value: unknown): DiarizationState | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return undefined;
  const { status, progress, num_speakers: numSpeakers, speakers } = value;
  const error = parseError(value["error"]);
  if (
    !isDiarizationStatus(status) ||
    error === undefined ||
    !numberOrNull(progress) ||
    !numberOrNull(numSpeakers) ||
    !numberOrNull(speakers)
  ) {
    return undefined;
  }
  return { status, error, progress, num_speakers: numSpeakers, speakers };
}

/** Объект распознавания из JSON; некорректный — `null`. */
export function parseJob(value: unknown): TranscriptionJob | null {
  if (!isRecord(value)) return null;
  const {
    id,
    status,
    source,
    title,
    filename,
    model,
    language,
    duration,
    progress,
    queue_position: queuePosition,
    has_audio: hasAudio,
    retryable,
    created_at: createdAt,
    started_at: startedAt,
    finished_at: finishedAt,
    snippet,
  } = value;
  const error = parseError(value["error"]);
  const diarization = parseDiarization(value["diarization"]);
  if (
    diarization === undefined ||
    typeof id !== "string" ||
    !isStatus(status) ||
    (source !== "ui" && source !== "api") ||
    typeof title !== "string" ||
    typeof filename !== "string" ||
    typeof model !== "string" ||
    !stringOrNull(language) ||
    !numberOrNull(duration) ||
    !numberOrNull(progress) ||
    !numberOrNull(queuePosition) ||
    error === undefined ||
    typeof hasAudio !== "boolean" ||
    typeof retryable !== "boolean" ||
    typeof createdAt !== "string" ||
    !stringOrNull(startedAt) ||
    !stringOrNull(finishedAt)
  ) {
    return null;
  }
  const job: TranscriptionJob = {
    id,
    status,
    source,
    title,
    filename,
    model,
    language,
    duration,
    progress,
    queue_position: queuePosition,
    error,
    has_audio: hasAudio,
    retryable,
    created_at: createdAt,
    started_at: startedAt,
    finished_at: finishedAt,
    diarization,
  };
  if (typeof snippet === "string") job.snippet = snippet;
  return job;
}

function jobFromText(text: string): TranscriptionJob {
  const job = parseJob(JSON.parse(text));
  if (job === null) throw new Error("Некорректный ответ сервера истории");
  return job;
}

async function requestJob(url: string, init?: RequestInit): Promise<TranscriptionJob> {
  return jobFromText(await (await request(url, init)).text());
}

export interface CreateOptions {
  model: string;
  language: string | null;
  title: string | null;
  /** Разметить спикеров сразу после распознавания (этап 7). */
  diarize?: boolean;
  /** Число спикеров, если известно; `null` — определить автоматически. */
  numSpeakers?: number | null;
  /** Имена и термины, которые Whisper должен узнавать (этап 8). */
  hotwords?: string;
}

/** Фоновое распознавание: загрузка с прогрессом (XHR), ответ 202 — запись `queued`. */
export function createTranscription(
  file: File,
  options: CreateOptions,
  hooks: UploadHooks = {},
  createXhr?: () => XhrLike,
): Promise<TranscriptionJob> {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("model", options.model);
  if (options.language !== null) form.append("language", options.language);
  if (options.title !== null) form.append("title", options.title);
  if (options.hotwords !== undefined && options.hotwords !== "") {
    form.append("hotwords", options.hotwords);
  }
  if (options.diarize === true) {
    form.append("diarize", "true");
    if (options.numSpeakers !== undefined && options.numSpeakers !== null) {
      form.append("num_speakers", String(options.numSpeakers));
    }
  }
  return xhrUpload(BASE, form, jobFromText, hooks, createXhr);
}

export function getTranscription(id: string, signal?: AbortSignal): Promise<TranscriptionJob> {
  return requestJob(`${BASE}/${encodeURIComponent(id)}`, signal ? { signal } : {});
}

export async function listTranscriptions(
  params: { q?: string; before?: string },
  signal?: AbortSignal,
): Promise<TranscriptionPage> {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q !== "") query.set("q", params.q);
  if (params.before !== undefined) query.set("before", params.before);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const response = await request(`${BASE}${suffix}`, signal ? { signal } : {});
  const data: unknown = JSON.parse(await response.text());
  if (!isRecord(data) || !Array.isArray(data["data"])) {
    throw new Error("Некорректный ответ сервера истории");
  }
  const next = data["next"];
  return {
    data: data["data"].map(parseJob).filter((job): job is TranscriptionJob => job !== null),
    next: typeof next === "string" ? next : null,
  };
}

/** Текст, распознанный к этому моменту; `after` — сколько сегментов уже есть на странице. */
export async function getPartial(id: string, after: number): Promise<Segment[]> {
  const response = await request(
    `${BASE}/${encodeURIComponent(id)}/partial?after=${String(after)}`,
  );
  const data: unknown = JSON.parse(await response.text());
  if (!isRecord(data) || !Array.isArray(data["segments"])) {
    throw new Error("Некорректный ответ сервера истории");
  }
  return data["segments"].map(parseSegment).filter((s): s is Segment => s !== null);
}

/** Результат (`verbose_json`, со словами, если сохранены). */
export async function getResult(id: string): Promise<Transcription> {
  const response = await request(`${BASE}/${encodeURIComponent(id)}/result`);
  return parseTranscription(await response.text());
}

/** Правка строки расшифровки; ответ — результат целиком. */
export async function editResult(
  id: string,
  target: EditTarget,
  text: string,
  revision: number,
): Promise<Transcription> {
  const response = await request(`${BASE}/${encodeURIComponent(id)}/result`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...target, text, revision }),
  });
  return parseTranscription(await response.text());
}

/** Возврат к распознанному тексту. */
export async function resetResult(id: string, revision: number): Promise<Transcription> {
  const response = await request(`${BASE}/${encodeURIComponent(id)}/result/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ revision }),
  });
  return parseTranscription(await response.text());
}

/** Аудио записи целиком: `<audio src>` не умеет заголовок `Authorization`. */
export async function getAudio(id: string): Promise<Blob> {
  return (await request(`${BASE}/${encodeURIComponent(id)}/audio`)).blob();
}

export function renameTranscription(id: string, title: string): Promise<TranscriptionJob> {
  return requestJob(`${BASE}/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export function cancelTranscription(id: string): Promise<TranscriptionJob> {
  return requestJob(`${BASE}/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

export function retryTranscription(id: string): Promise<TranscriptionJob> {
  return requestJob(`${BASE}/${encodeURIComponent(id)}/retry`, { method: "POST" });
}

export async function deleteTranscription(id: string): Promise<void> {
  await request(`${BASE}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** Разметка спикеров готовой записи (или заново) — в очередь сервера. */
export function requestDiarization(
  id: string,
  numSpeakers: number | null,
): Promise<TranscriptionJob> {
  return requestJob(`${BASE}/${encodeURIComponent(id)}/diarize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ num_speakers: numSpeakers }),
  });
}

/** Имена спикеров (`""` — сброс к «Спикер N»); ответ — разметка целиком. */
export async function renameSpeakers(
  id: string,
  names: Record<string, string>,
): Promise<SpeakerData> {
  const response = await request(`${BASE}/${encodeURIComponent(id)}/speakers`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ names }),
  });
  const speakers = parseSpeakers(JSON.parse(await response.text()));
  if (speakers === null) throw new Error("Некорректный ответ сервера истории");
  return speakers;
}

export async function clearSpeakers(id: string): Promise<void> {
  await request(`${BASE}/${encodeURIComponent(id)}/speakers`, { method: "DELETE" });
}
