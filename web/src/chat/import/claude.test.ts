import { describe, expect, test } from "vitest";
import { isClaudeExport, parseClaude } from "./claude";
import { block, claudeConversation } from "./testExports";

const NOW = new Date("2026-11-30T12:00:00Z");

function texts(value: unknown) {
  return parseClaude([value], NOW).conversations[0]?.messages.map((m) => [m.role, m.text]);
}

describe("isClaudeExport", () => {
  test("массив диалогов с chat_messages", () => {
    expect(isClaudeExport([claudeConversation([])])).toBe(true);
    expect(isClaudeExport([{ mapping: {} }])).toBe(false);
  });
});

describe("parseClaude", () => {
  test("диалог: uuid, название, ISO-даты, блоки content и рассуждения", () => {
    const parsed = parseClaude(
      [
        claudeConversation([
          { sender: "human", content: [block("Привет")] },
          {
            sender: "assistant",
            content: [
              { type: "thinking", thinking: "Поздороваться" },
              block("Здравствуйте!"),
              { type: "tool_use", name: "web_search", input: { query: "x" } },
              { type: "tool_result", content: [block("результат")] },
              block("Чем помочь?"),
            ],
          },
        ]),
      ],
      NOW,
    );
    expect(parsed.conversations).toEqual([
      {
        source: "claude",
        id: "claude-1",
        title: "Диалог Claude",
        createdAt: "2024-03-01T10:00:00.000Z",
        updatedAt: "2024-03-02T10:00:00.000Z",
        messages: [
          { role: "user", text: "Привет", images: [] },
          {
            role: "assistant",
            text: "Здравствуйте!\n\nЧем помочь?",
            reasoning: "Поздороваться",
            status: "done",
            error: null,
            usage: null,
            model: null,
          },
        ],
      },
    ]);
  });

  test("нет content — поле text; модель из диалога; пустое название", () => {
    const parsed = parseClaude(
      [
        claudeConversation(
          [
            { sender: "human", text: "Вопрос" },
            { sender: "assistant", text: "Ответ", content: [] },
          ],
          { name: "", model: "claude-sonnet-4" },
        ),
      ],
      NOW,
    );
    const conversation = parsed.conversations[0];
    expect(conversation?.title).toBe("Без названия");
    expect(conversation?.messages.map((m) => m.text)).toEqual(["Вопрос", "Ответ"]);
    expect(conversation?.messages[1]).toMatchObject({ model: "claude-sonnet-4" });
  });

  test("вложения: текст в ограде, без содержимого и файлы — пометка", () => {
    expect(
      texts(
        claudeConversation([
          {
            sender: "human",
            text: "Посмотри файлы",
            attachments: [
              { file_name: "notes.md", extracted_content: "# Заметки\n```\nкод\n```" },
              { file_name: "empty.txt", extracted_content: "" },
            ],
            files: [{ file_name: "photo.png" }, { file_name: "notes.md" }],
          },
        ]),
      ),
    ).toEqual([
      [
        "user",
        "Посмотри файлы\n\n**Вложение: notes.md**\n\n````\n# Заметки\n```\nкод\n```\n````\n\n" +
          "[Файл empty.txt не импортирован]\n\n[Файл photo.png не импортирован]",
      ],
    ]);
  });

  test("parent_message_uuid — ветка последнего сообщения", () => {
    const root = "00000000-0000-4000-8000-000000000000";
    expect(
      texts(
        claudeConversation([
          {
            uuid: "q",
            parent_message_uuid: root,
            sender: "human",
            text: "Вопрос",
            created_at: "2024-03-01T10:00:00Z",
          },
          {
            uuid: "a1",
            parent_message_uuid: "q",
            sender: "assistant",
            text: "Первый",
            created_at: "2024-03-01T10:01:00Z",
          },
          {
            uuid: "a2",
            parent_message_uuid: "q",
            sender: "assistant",
            text: "Второй",
            created_at: "2024-03-01T10:02:00Z",
          },
          {
            uuid: "q2",
            parent_message_uuid: "a1",
            sender: "human",
            text: "Ветка 1",
            created_at: "2024-03-01T10:01:30Z",
          },
        ]),
      ),
    ).toEqual([
      ["user", "Вопрос"],
      ["assistant", "Второй"],
    ]);
  });

  test("без uuid — ошибка; неизвестный sender пропускается; пустой диалог считается", () => {
    const parsed = parseClaude(
      [
        claudeConversation([{ sender: "human", text: "x" }], { uuid: undefined, name: "Без id" }),
        claudeConversation([{ sender: "system", text: "x" }], { uuid: "e" }),
      ],
      NOW,
    );
    expect(parsed.errors).toEqual(["«Без id»: нет id диалога"]);
    expect(parsed.empty).toBe(1);
  });
});
