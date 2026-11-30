/**
 * Создание импортированных диалогов по одному (этап 6.3). Повтор — «уже были» (409
 * `conversation_exists`), ошибка одного диалога — в список, сеть или 5xx — остановка: повторный
 * импорт докачает остальное.
 */

import type { createConversation } from "../../api/conversations";
import { ApiError, userMessage } from "../../api/errors";
import type { ApiChatSettings } from "../../api/types";
import { plural } from "../../documents/format";
import type { ImportedConversation } from "./common";

export type CreateConversation = typeof createConversation;

export interface RunResult {
  created: number;
  existed: number;
  errors: { name: string; message: string }[];
  /** Почему импорт остановился; `null` — дошёл до конца. */
  aborted: string | null;
}

export interface RunOptions {
  /** Настройки чата для новых диалогов — как у нового чата. */
  settings: ApiChatSettings;
  create: CreateConversation;
  onProgress: (done: number, total: number) => void;
}

function isFatal(error: unknown): boolean {
  return !(error instanceof ApiError) || error.status === null || error.status >= 500;
}

export async function runImport(
  items: ImportedConversation[],
  options: RunOptions,
): Promise<RunResult> {
  const result: RunResult = { created: 0, existed: 0, errors: [], aborted: null };
  options.onProgress(0, items.length);
  for (const [index, item] of items.entries()) {
    try {
      // по одному: тело запроса небольшое, порядок ошибок совпадает с файлом
      // oxlint-disable-next-line no-await-in-loop
      await options.create({
        title: item.title,
        settings: options.settings,
        messages: item.messages,
        imported: {
          source: item.source,
          id: item.id,
          created_at: item.createdAt,
          updated_at: item.updatedAt,
        },
      });
      result.created += 1;
    } catch (error) {
      if (error instanceof ApiError && error.code === "conversation_exists") {
        result.existed += 1;
      } else if (isFatal(error)) {
        result.aborted =
          `Импорт прерван: ${userMessage(error)}. ` +
          "Повторите — уже импортированные диалоги пропустятся";
        return result;
      } else {
        result.errors.push({ name: item.title, message: userMessage(error) });
      }
    }
    options.onProgress(index + 1, items.length);
  }
  return result;
}

/** «Импортировано 2 диалога, уже были в истории: 1, пустых пропущено: 1». */
export function summary(result: RunResult, empty: number): string {
  const n = result.created;
  const verb = plural(n, "Импортирован", "Импортировано", "Импортировано");
  let text = `${verb} ${String(n)} ${plural(n, "диалог", "диалога", "диалогов")}`;
  if (result.existed > 0) text += `, уже были в истории: ${String(result.existed)}`;
  if (empty > 0) text += `, пустых пропущено: ${String(empty)}`;
  return text;
}
