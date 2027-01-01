/** Типы ответов шлюза, которые использует UI. */

export type ModelKind = "transcription" | "chat" | "diarization" | "embedding";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface UiModel {
  id: string;
  kind: ModelKind;
  /** Окно контекста чат-модели в токенах (этап 9). */
  context_length?: number;
  /** Облачная модель (этап 13): запрос уходит в интернет и может стоить денег. */
  cloud?: boolean;
  /** Название стороннего шлюза (этап 14); у OpenRouter поля нет. */
  provider?: string;
  /** Допустимые уровни рассуждений, от слабого; нет поля — неизвестны, пусто — выбирать нечего. */
  efforts?: readonly ReasoningEffort[];
  /** Уровень, с которым модель отвечает, если он не задан. */
  default_effort?: ReasoningEffort;
}

export interface UiLanguage {
  code: string;
  name: string;
}

/** Ответ `GET /ui/config`. */
export interface UiConfig {
  max_upload_mb: number;
  /** Предел текста документа (этап 6). */
  max_document_mb: number;
  auth_required: boolean;
  default_transcription: string;
  /** Модель разметки спикеров (этап 7); `null` — разметка не настроена. */
  default_diarization: string | null;
  models: UiModel[];
  languages: UiLanguage[];
  /** Поиск в интернете настроен (этап 19). */
  web_search?: boolean;
}

/** Сегмент `verbose_json` (прочие поля ответа UI не нужны). */
export interface Segment {
  id: number;
  start: number;
  end: number;
  text: string;
}

/** Слово `verbose_json` с таймкодами (секунды); пробел перед словом — как отдал Whisper. */
export interface Word {
  word: string;
  start: number;
  end: number;
}

/** Реплика разметки спикеров: метка `S1…Sn` по порядку первого появления. */
export interface SpeakerTurn {
  start: number;
  end: number;
  speaker: string;
}

/** Разметка спикеров записи (этап 7); `names` — имена, данные пользователем. */
export interface SpeakerData {
  model: string;
  turns: SpeakerTurn[];
  names: Record<string, string>;
}

/** Результат распознавания; `raw` — тело ответа как есть (для скачивания json). */
export interface Transcription {
  text: string;
  language: string;
  duration: number;
  segments: Segment[];
  /** Пустой массив, если сервер слов не вернул. */
  words: Word[];
  /** Разметка спикеров; `null` — её нет. */
  speakers: SpeakerData | null;
  /** Счётчик правок текста: уходит обратно при сохранении, чужой — 409 (этап 8). */
  revision: number;
  /** Текст отличается от распознанного. */
  edited: boolean;
  raw: string;
}

/** Строка для правки: полуинтервал слов, а у записи без слов — `id` сегмента. */
export type EditTarget = { words: readonly [number, number] } | { segment: number };

export type DiarizationStatus = "queued" | "running" | "done" | "failed";

/** Состояние разметки спикеров записи; `num_speakers` — запрошено, `speakers` — найдено. */
export interface DiarizationState {
  status: DiarizationStatus;
  error: { code: string; message: string } | null;
  progress: number | null;
  num_speakers: number | null;
  speakers: number | null;
}

/** Статус распознавания в истории (`/api/transcriptions`). */
export type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";

/** Объект распознавания `/api/transcriptions/{id}`. */
export interface TranscriptionJob {
  id: string;
  status: JobStatus;
  source: "ui" | "api";
  title: string;
  filename: string;
  model: string;
  language: string | null;
  duration: number | null;
  progress: number | null;
  queue_position: number | null;
  error: { code: string; message: string } | null;
  has_audio: boolean;
  /** «Повторить» доступно (загрузка ещё хранится). */
  retryable: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** Разметка спикеров; `null` — не запрашивалась. */
  diarization: DiarizationState | null;
  /** Фрагмент текста с «совпадениями» — только в результатах поиска. */
  snippet?: string;
}

export interface TranscriptionPage {
  data: TranscriptionJob[];
  next: string | null;
}

/** Откуда импортирован диалог (этап 6.3): исходный id и даты (ISO-8601 с поясом). */
export interface ImportedOrigin {
  source: string;
  id: string;
  created_at: string;
  updated_at: string;
}

/** Настройки диалога в API (`/api/conversations`). */
export interface ApiChatSettings {
  model: string;
  system_prompt: string;
  temperature: number | null;
  max_tokens: number | null;
  reasoning_effort: ReasoningEffort | null;
  /** Искать в интернете на каждый вопрос (этап 19); нет поля — не искать. */
  web_search?: boolean;
}

/** Страница из интернета, на которую опирается ответ. */
export interface WebSource {
  url: string;
  title: string;
  site: string;
  /** ГГГГ-ММ-ДД */
  date: string | null;
  text: string;
  /** Иначе страница не открылась, и `text` — описание из поисковика. */
  full: boolean;
}

/** Что искали для ответа и что нашли. */
export interface WebAnswer {
  queries: string[];
  sources: WebSource[];
  /** Сколько страниц было в выдаче; у ответов до этапа 19.1 не указано. */
  found?: number;
}

export interface ApiUsage {
  prompt_tokens: number;
  completion_tokens: number;
}

/** Другие варианты сообщения (этап 20): `index` — место показанного среди всех. */
export interface ApiVariants {
  index: number;
  others: ApiMessage[][];
}

export interface ApiUserMessage {
  role: "user";
  text: string;
  images: { name: string; data_url: string }[];
  variants?: ApiVariants;
}

export interface ApiAssistantMessage {
  role: "assistant";
  text: string;
  reasoning: string;
  status: "done" | "stopped" | "error";
  error: string | null;
  usage: ApiUsage | null;
  model: string | null;
  web?: WebAnswer;
  variants?: ApiVariants;
}

export type ApiMessage = ApiUserMessage | ApiAssistantMessage;

/** Диалог без сообщений (ответ `PATCH`). */
export interface ConversationMeta {
  id: string;
  title: string;
  settings: ApiChatSettings;
  revision: number;
  message_count: number;
  created_at: string;
  updated_at: string;
  /** Вопрос к документу (этап 6); у обычного диалога — `null`. */
  document_id: string | null;
  quote: string | null;
  context: string | null;
}

export interface Conversation extends ConversationMeta {
  messages: ApiMessage[];
  /** Ответ по архиву (этап 11): найденные фрагменты; у остальных — `null`. */
  sources?: AnswerSource[] | null;
}

/** Элемент списка диалогов; `snippet` — только в результатах поиска (`null` — совпало название). */
export interface ConversationItem {
  id: string;
  title: string;
  model: string;
  message_count: number;
  created_at: string;
  updated_at: string;
  document_id: string | null;
  quote: string | null;
  snippet?: string;
}

export interface ConversationPage {
  data: ConversationItem[];
  next: string | null;
}

/** Ответ `PUT /api/conversations/{id}/messages`. */
export interface TailResult {
  revision: number;
  updated_at: string;
  message_count: number;
}

/** Привязка вопроса к документу при создании диалога. */
/** Привязка вопроса к записи (этап 9): `context` — расшифровка или заметки по ней. */
export interface TranscriptionLink {
  id: string;
  context: string;
}

export interface DocumentLink {
  id: string;
  quote: string;
  context: string;
}

export type DocumentFormat = "markdown" | "text";

/** Документ без текста (ответ `PATCH`, элемент списка). */
export interface DocumentMeta {
  id: string;
  title: string;
  filename: string;
  format: DocumentFormat;
  chars: number;
  revision: number;
  question_count: number;
  created_at: string;
  updated_at: string;
}

/** Элемент списка документов; `snippet` — только в результатах поиска (`null` — совпало название). */
export interface DocumentItem extends DocumentMeta {
  snippet?: string;
}

export interface ApiDocument extends DocumentMeta {
  text: string;
}

export interface DocumentPage {
  data: DocumentItem[];
  next: string | null;
}

/** Ответ `PUT /api/documents/{id}/text`. */
export interface TextWriteResult {
  revision: number;
  updated_at: string;
  chars: number;
}

/** Где найдено (этап 11). */
export type SearchKind = MaterialKind | "knowledge";

/** Материал архива: лежит в проекте, открывается агентам. */
export type MaterialKind = "transcription" | "document" | "conversation";

/** Найденный фрагмент; заполнено место того вида, к которому относится источник. */
export interface SearchHit {
  kind: SearchKind;
  id: string;
  title: string;
  /** Название, а за ним путь заголовков документа или вопрос, на который отвечает сообщение. */
  caption: string;
  created_at: string;
  text: string;
  score: number;
  /** Секунды записи. */
  start: number | null;
  end: number | null;
  speakers: string[];
  /** Смещения в тексте документа или страницы базы знаний. */
  char_start: number | null;
  char_end: number | null;
  /** Позиция сообщения в диалоге. */
  message: number | null;
}

/** Источник сохранённого ответа; `deleted` — его больше нет, осталась цитата. */
export interface AnswerSource extends SearchHit {
  deleted?: boolean;
}

/** Привязка ответа к архиву: что видела модель и где это найдено. */
export interface SearchLink {
  context: string;
  sources: SearchHit[];
}

/** `words` — модель поиска не участвовала: искали только по словам. */
export interface SearchResult {
  mode: "hybrid" | "words";
  data: SearchHit[];
}

export interface SearchFailure {
  kind: SearchKind;
  id: string;
  title: string;
  message: string;
}

export interface SearchStatus {
  /** Модель поиска настроена. */
  enabled: boolean;
  /** Модель отвечает: скачана и Ollama запущена. */
  available: boolean;
  model: string | null;
  total: number;
  indexed: number;
  failed: SearchFailure[];
}
