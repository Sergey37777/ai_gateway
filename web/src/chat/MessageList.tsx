import { useLayoutEffect, useRef } from "react";
import { Message, type RenderAssistant } from "./Message";
import type { ChatMessage } from "./state";
import { useFollowEnd } from "./useFollowEnd";

interface Props {
  messages: ChatMessage[];
  busy: boolean;
  onEdit: (id: number, text: string) => void;
  onRegenerate: () => void;
  /** Показать соседний вариант сообщения (этап 20). */
  onVariant: (id: number, step: number) => void;
  /** Содержимое ответа модели вместо Markdown (правки документа). */
  renderAssistant?: RenderAssistant;
}

export function MessageList({
  messages,
  busy,
  onEdit,
  onRegenerate,
  onVariant,
  renderAssistant,
}: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { shift } = useFollowEnd(endRef);
  // сообщение, у которого переключили вариант: где оно было на экране
  const switched = useRef<{ index: number; top: number; step: number } | null>(null);

  useLayoutEffect(() => {
    const before = switched.current;
    const element = before === null ? undefined : listRef.current?.children[before.index];
    if (before === null || element === undefined) return;
    switched.current = null;
    shift(element.getBoundingClientRect().top - before.top);
    // сообщение нарисовано заново: фокус — на той же стрелке, на краю — на соседней
    const buttons = [...element.querySelectorAll<HTMLButtonElement>("[data-step]")];
    const enabled = buttons.filter((button) => !button.disabled);
    const same = enabled.find((button) => button.dataset["step"] === String(before.step));
    (same ?? enabled[0])?.focus({ preventScroll: true });
  });

  return (
    <div className="chat-messages" ref={listRef}>
      {messages.map((message, index) => (
        <Message
          key={message.id}
          message={message}
          isLast={index === messages.length - 1}
          busy={busy}
          onEdit={onEdit}
          onRegenerate={onRegenerate}
          onVariant={(step) => {
            const element = listRef.current?.children[index];
            const top = element?.getBoundingClientRect().top ?? 0;
            switched.current = { index, top, step };
            onVariant(message.id, step);
          }}
          {...(renderAssistant !== undefined && { renderAssistant })}
        />
      ))}
      <div ref={endRef} />
    </div>
  );
}
