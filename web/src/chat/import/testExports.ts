/** Синтетические экспорты ChatGPT и Claude для тестов импорта (этап 6.3). */

type Json = Record<string, unknown>;

export interface GptNode {
  id: string;
  parent: string | null;
  role?: string;
  /** `content` сообщения; без него узел — корень без сообщения. */
  content?: Json;
  message?: Json;
  metadata?: Json;
  createTime?: number;
}

export const text = (...parts: unknown[]): Json => ({ content_type: "text", parts });

/** Диалог ChatGPT: узлы связываются по `parent`, `children` вычисляются. */
export function gptConversation(nodes: GptNode[], extra: Json = {}): Json {
  const mapping: Record<string, Json> = {};
  for (const node of nodes) {
    const children = nodes.filter((n) => n.parent === node.id).map((n) => n.id);
    const message =
      node.content === undefined
        ? null
        : {
            id: node.id,
            author: { role: node.role ?? "user" },
            content: node.content,
            create_time: node.createTime ?? null,
            recipient: "all",
            weight: 1,
            metadata: node.metadata ?? {},
            ...node.message,
          };
    mapping[node.id] = { id: node.id, parent: node.parent, children, message };
  }
  const last = nodes.at(-1);
  return {
    id: "gpt-1",
    title: "Диалог ChatGPT",
    create_time: 1709287200,
    update_time: 1709373600.5,
    mapping,
    current_node: last?.id ?? null,
    default_model_slug: "gpt-4o",
    ...extra,
  };
}

/** Простой диалог ChatGPT: корень, затем чередование user/assistant. */
export function gptSimple(messages: string[], extra: Json = {}): Json {
  const nodes: GptNode[] = [{ id: "root", parent: null }];
  messages.forEach((value, index) => {
    nodes.push({
      id: `n${String(index)}`,
      parent: index === 0 ? "root" : `n${String(index - 1)}`,
      role: index % 2 === 0 ? "user" : "assistant",
      content: text(value),
    });
  });
  return gptConversation(nodes, extra);
}

export interface ClaudeMessage {
  sender: string;
  text?: string;
  content?: Json[];
  attachments?: Json[];
  files?: Json[];
  uuid?: string;
  parent_message_uuid?: string;
  created_at?: string;
}

export function claudeConversation(messages: ClaudeMessage[], extra: Json = {}): Json {
  return {
    uuid: "claude-1",
    name: "Диалог Claude",
    created_at: "2024-03-01T10:00:00.000000Z",
    updated_at: "2024-03-02T10:00:00.000000Z",
    account: { uuid: "acc" },
    chat_messages: messages,
    ...extra,
  };
}

export const block = (value: string): Json => ({ type: "text", text: value });
