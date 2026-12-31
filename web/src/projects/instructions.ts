/** Указания проекта в запросе к модели. */

import type { ChatCompletionCreateParamsStreaming } from "openai/resources/chat/completions";

const HEAD = "Указания пользователя для этого проекта:";

/** Указания — перед системным промптом экрана: правила ответа и контекст остаются за ними. */
export function withInstructions(
  body: ChatCompletionCreateParamsStreaming,
  instructions: string,
): ChatCompletionCreateParamsStreaming {
  const text = instructions.trim();
  if (text === "") return body;
  const own = `${HEAD}\n${text}`;
  const [first, ...rest] = body.messages;
  if (first?.role === "system" && typeof first.content === "string") {
    const system = { ...first, content: `${own}\n\n${first.content}` };
    return { ...body, messages: [system, ...rest] };
  }
  return { ...body, messages: [{ role: "system", content: own }, ...body.messages] };
}
