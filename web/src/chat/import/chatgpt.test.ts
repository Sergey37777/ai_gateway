import { describe, expect, test } from "vitest";
import { isChatGptExport, parseChatGpt } from "./chatgpt";
import { gptConversation, gptSimple, text, type GptNode } from "./testExports";

const NOW = new Date("2026-11-30T12:00:00Z");

function texts(value: unknown) {
  const parsed = parseChatGpt([value], NOW);
  return parsed.conversations[0]?.messages.map((m) => [m.role, m.text]);
}

describe("isChatGptExport", () => {
  test("массив диалогов с mapping", () => {
    expect(isChatGptExport([gptSimple(["a"])])).toBe(true);
    expect(isChatGptExport([{ uuid: "x", chat_messages: [] }])).toBe(false);
    expect(isChatGptExport({ mapping: {} })).toBe(false);
  });
});

describe("parseChatGpt", () => {
  test("простой диалог: id, название, даты из секунд, модель по умолчанию", () => {
    const parsed = parseChatGpt([gptSimple(["Привет", "Здравствуйте"])], NOW);
    expect(parsed.errors).toEqual([]);
    expect(parsed.conversations).toEqual([
      {
        source: "chatgpt",
        id: "gpt-1",
        title: "Диалог ChatGPT",
        createdAt: "2024-03-01T10:00:00.000Z",
        updatedAt: "2024-03-02T10:00:00.500Z",
        messages: [
          { role: "user", text: "Привет", images: [] },
          {
            role: "assistant",
            text: "Здравствуйте",
            reasoning: "",
            status: "done",
            error: null,
            usage: null,
            model: "gpt-4o",
          },
        ],
      },
    ]);
  });

  test("берётся активная ветка по current_node", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      { id: "q", parent: "root", content: text("Вопрос") },
      { id: "old", parent: "q", role: "assistant", content: text("Старый ответ") },
      { id: "new", parent: "q", role: "assistant", content: text("Новый ответ") },
    ];
    expect(texts(gptConversation(nodes, { current_node: "new" }))).toEqual([
      ["user", "Вопрос"],
      ["assistant", "Новый ответ"],
    ]);
  });

  test("нет current_node — самый поздний лист", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      { id: "q", parent: "root", content: text("Вопрос"), createTime: 1 },
      { id: "a", parent: "q", role: "assistant", content: text("Поздний"), createTime: 30 },
      { id: "b", parent: "q", role: "assistant", content: text("Ранний"), createTime: 20 },
    ];
    expect(texts(gptConversation(nodes, { current_node: null }))).toEqual([
      ["user", "Вопрос"],
      ["assistant", "Поздний"],
    ]);
  });

  test("скрытые, системные, инструменты и обращения к инструментам пропускаются", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      { id: "sys", parent: "root", role: "system", content: text("Ты помощник") },
      {
        id: "ctx",
        parent: "sys",
        role: "user",
        content: { content_type: "user_editable_context", user_profile: "я" },
      },
      {
        id: "hidden",
        parent: "ctx",
        role: "user",
        content: text("скрыто"),
        metadata: { is_visually_hidden_from_conversation: true },
      },
      { id: "q", parent: "hidden", content: text("Найди новости") },
      {
        id: "call",
        parent: "q",
        role: "assistant",
        content: text('{"query": "новости"}'),
        message: { recipient: "web" },
      },
      { id: "tool", parent: "call", role: "tool", content: text("результаты поиска") },
      {
        id: "weightless",
        parent: "tool",
        role: "assistant",
        content: text("невидимо"),
        message: { weight: 0 },
      },
      { id: "a", parent: "weightless", role: "assistant", content: text("Вот новости") },
    ];
    expect(texts(gptConversation(nodes))).toEqual([
      ["user", "Найди новости"],
      ["assistant", "Вот новости"],
    ]);
  });

  test("картинка → пометка; рассуждения и код Python; ответ из нескольких узлов — один", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      {
        id: "q",
        parent: "root",
        content: {
          content_type: "multimodal_text",
          parts: [
            { content_type: "image_asset_pointer", asset_pointer: "file-service://x" },
            "Что тут?",
          ],
        },
      },
      {
        id: "think",
        parent: "q",
        role: "assistant",
        content: {
          content_type: "thoughts",
          thoughts: [{ summary: "План", content: "Посмотрю на картинку" }],
        },
      },
      {
        id: "code",
        parent: "think",
        role: "assistant",
        content: { content_type: "code", language: "unknown", text: "print(1)" },
        message: { recipient: "python" },
      },
      {
        id: "out",
        parent: "code",
        role: "tool",
        content: { content_type: "execution_output", text: "1" },
      },
      {
        id: "a",
        parent: "out",
        role: "assistant",
        content: text("Это кот"),
        metadata: { model_slug: "o3" },
      },
    ];
    const message = parseChatGpt([gptConversation(nodes)], NOW).conversations[0]?.messages;
    expect(message).toEqual([
      { role: "user", text: "[Изображение не импортировано]\n\nЧто тут?", images: [] },
      {
        role: "assistant",
        text: "```python\nprint(1)\n```\n\nЭто кот",
        reasoning: "Посмотрю на картинку",
        status: "done",
        error: null,
        usage: null,
        model: "o3",
      },
    ]);
  });

  test("текст канала commentary уходит в рассуждения; маркеры цитат убираются", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      { id: "q", parent: "root", content: text("Вопрос") },
      {
        id: "c",
        parent: "q",
        role: "assistant",
        content: text("Сначала поищу"),
        message: { channel: "commentary" },
      },
      {
        id: "a",
        parent: "c",
        role: "assistant",
        content: text("Ответ\ue200cite\ue202turn0search0\ue201."),
        message: { channel: "final" },
      },
    ];
    const answer = parseChatGpt([gptConversation(nodes)], NOW).conversations[0]?.messages[1];
    expect(answer).toMatchObject({ text: "Ответ.", reasoning: "Сначала поищу" });
  });

  test("голосовой режим: расшифровка берётся, аудио — нет", () => {
    const nodes: GptNode[] = [
      { id: "root", parent: null },
      {
        id: "q",
        parent: "root",
        content: {
          content_type: "multimodal_text",
          parts: [
            { content_type: "audio_transcription", text: "Скажи привет" },
            { content_type: "audio_asset_pointer", asset_pointer: "sediment://x" },
          ],
        },
      },
    ];
    expect(texts(gptConversation(nodes))).toEqual([["user", "Скажи привет"]]);
  });

  test("цикл в parent не зацикливает разбор", () => {
    const nodes: GptNode[] = [
      { id: "a", parent: "b", content: text("A") },
      { id: "b", parent: "a", role: "assistant", content: text("B") },
    ];
    expect(texts(gptConversation(nodes, { current_node: "b" }))).toEqual([
      ["user", "A"],
      ["assistant", "B"],
    ]);
  });

  test("id из conversation_id; без id — ошибка, остальные диалоги целы; пустые считаются", () => {
    const parsed = parseChatGpt(
      [
        gptSimple(["Раз"], { id: undefined, conversation_id: "cid" }),
        gptSimple(["Два"], { id: undefined, title: "Безымянный" }),
        gptSimple([], { id: "empty" }),
        "мусор",
      ],
      NOW,
    );
    expect(parsed.conversations.map((c) => c.id)).toEqual(["cid"]);
    expect(parsed.empty).toBe(1);
    expect(parsed.errors).toEqual([
      "«Безымянный»: нет id диалога",
      "Диалог 4: некорректная запись",
    ]);
  });
});
