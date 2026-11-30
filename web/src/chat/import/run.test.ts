import { describe, expect, test, vi } from "vitest";
import { ApiError } from "../../api/errors";
import type { ApiChatSettings, Conversation } from "../../api/types";
import type { ImportedConversation } from "./common";
import { runImport, summary, type CreateConversation } from "./run";

const SETTINGS: ApiChatSettings = {
  model: "gemma4:12b",
  system_prompt: "",
  temperature: null,
  max_tokens: null,
  reasoning_effort: null,
};

function item(id: string): ImportedConversation {
  return {
    source: "claude",
    id,
    title: `Диалог ${id}`,
    createdAt: "2024-03-01T10:00:00.000Z",
    updatedAt: "2024-03-02T10:00:00.000Z",
    messages: [{ role: "user", text: "Привет", images: [] }],
  };
}

const created: Conversation = {
  id: "new",
  title: "Диалог",
  settings: SETTINGS,
  revision: 0,
  message_count: 1,
  created_at: "2024-03-01T10:00:00Z",
  updated_at: "2024-03-02T10:00:00Z",
  document_id: null,
  quote: null,
  context: null,
  messages: [],
};

describe("runImport", () => {
  test("тело запроса: настройки чата и блок imported; ход по одному", async () => {
    const create = vi.fn<CreateConversation>().mockResolvedValue(created);
    const progress: [number, number][] = [];
    const result = await runImport([item("a"), item("b")], {
      settings: SETTINGS,
      create,
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(result).toEqual({ created: 2, existed: 0, errors: [], aborted: null });
    expect(create).toHaveBeenNthCalledWith(1, {
      title: "Диалог a",
      settings: SETTINGS,
      messages: [{ role: "user", text: "Привет", images: [] }],
      imported: {
        source: "claude",
        id: "a",
        created_at: "2024-03-01T10:00:00.000Z",
        updated_at: "2024-03-02T10:00:00.000Z",
      },
    });
    expect(progress).toEqual([
      [0, 2],
      [1, 2],
      [2, 2],
    ]);
  });

  test("409 conversation_exists — «уже были», 400 — ошибка и дальше", async () => {
    const create = vi
      .fn<CreateConversation>()
      .mockRejectedValueOnce(new ApiError("Диалог уже импортирован", 409, "conversation_exists"))
      .mockRejectedValueOnce(new ApiError("Название слишком длинное", 400, "invalid_request_error"))
      .mockResolvedValueOnce(created);
    const result = await runImport([item("a"), item("b"), item("c")], {
      settings: SETTINGS,
      create,
      onProgress: () => undefined,
    });
    expect(result).toEqual({
      created: 1,
      existed: 1,
      errors: [{ name: "Диалог b", message: "Название слишком длинное" }],
      aborted: null,
    });
  });

  test("сеть или 5xx — импорт останавливается", async () => {
    for (const error of [
      new ApiError("Шлюз недоступен", null),
      new ApiError("База данных недоступна", 503, "database_unavailable"),
    ]) {
      const create = vi
        .fn<CreateConversation>()
        .mockResolvedValueOnce(created)
        .mockRejectedValueOnce(error);
      // oxlint-disable-next-line no-await-in-loop
      const result = await runImport([item("a"), item("b"), item("c")], {
        settings: SETTINGS,
        create,
        onProgress: () => undefined,
      });
      expect(create).toHaveBeenCalledTimes(2);
      expect(result.created).toBe(1);
      expect(result.aborted).toBe(
        `Импорт прерван: ${error.message}. Повторите — уже импортированные диалоги пропустятся`,
      );
    }
  });
});

describe("summary", () => {
  test("итоговая строка", () => {
    expect(summary({ created: 2, existed: 1, errors: [], aborted: null }, 1)).toBe(
      "Импортировано 2 диалога, уже были в истории: 1, пустых пропущено: 1",
    );
    expect(summary({ created: 21, existed: 0, errors: [], aborted: null }, 0)).toBe(
      "Импортирован 21 диалог",
    );
    expect(summary({ created: 0, existed: 5, errors: [], aborted: null }, 0)).toBe(
      "Импортировано 0 диалогов, уже были в истории: 5",
    );
  });
});
