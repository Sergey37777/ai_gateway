import { useState, type ReactNode } from "react";
import { CopyButton } from "../components/CopyButton";
import { Markdown } from "./Markdown";
import type { AssistantMessage, ChatMessage, Lookup, UserMessage } from "./state";
import { quoted, withSources } from "./web/text";
import { WebMarkdown, WebSources } from "./web/WebSources";

/** Содержимое ответа модели (непустое `content`); по умолчанию — Markdown. */
export type RenderAssistant = (message: AssistantMessage) => ReactNode;

interface Props {
  message: ChatMessage;
  isLast: boolean;
  /** Идёт стрим — правка и перегенерация недоступны. */
  busy: boolean;
  onEdit: (id: number, text: string) => void;
  onRegenerate: () => void;
  renderAssistant?: RenderAssistant;
}

function UserBubble({
  message,
  busy,
  onEdit,
}: {
  message: UserMessage;
  busy: boolean;
  onEdit: Props["onEdit"];
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    return (
      <div className="message message-user">
        <textarea
          aria-label="Изменить сообщение"
          rows={3}
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <div className="message-actions">
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setDraft(null);
            }}
          >
            Отмена
          </button>
          <button
            type="button"
            disabled={busy || draft.trim() === ""}
            onClick={() => {
              onEdit(message.id, draft.trim());
              setDraft(null);
            }}
          >
            Сохранить и отправить
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="message message-user">
      {message.images.length > 0 && (
        <ul className="thumbs">
          {message.images.map((image, index) => (
            <li key={`${image.name}-${String(index)}`}>
              <img src={image.dataUrl} alt={image.name} />
            </li>
          ))}
        </ul>
      )}
      {message.text !== "" && <p className="message-text">{message.text}</p>}
      <div className="message-actions">
        <button
          type="button"
          className="button-link"
          disabled={busy}
          onClick={() => {
            setDraft(message.text);
          }}
        >
          Изменить
        </button>
      </div>
    </div>
  );
}

function waiting(lookup: Lookup | undefined): string {
  if (lookup === undefined) return "Генерация…";
  return lookup.step === "query" ? "Составляет запрос…" : `Ищет: ${quoted(lookup.queries)}…`;
}

function AssistantBubble({
  message,
  isLast,
  busy,
  onRegenerate,
  renderAssistant,
}: {
  message: AssistantMessage;
  isLast: boolean;
  busy: boolean;
  onRegenerate: () => void;
  renderAssistant: RenderAssistant | undefined;
}) {
  const streaming = message.status === "streaming";
  return (
    <div className="message message-assistant">
      {message.reasoning !== "" && (
        <details className="reasoning">
          <summary>
            Размышления
            {streaming && message.content === "" && <span className="muted"> — думает…</span>}
          </summary>
          <p className="reasoning-text">{message.reasoning}</p>
        </details>
      )}
      {message.content !== "" &&
        (renderAssistant !== undefined ? (
          renderAssistant(message)
        ) : message.web !== undefined ? (
          <WebMarkdown text={message.content} web={message.web} />
        ) : (
          <Markdown text={message.content} />
        ))}
      {streaming && message.content === "" && message.reasoning === "" && (
        <p className="muted typing">{waiting(message.lookup)}</p>
      )}
      {message.web !== undefined && <WebSources web={message.web} />}
      {message.status === "error" && message.error !== null && (
        <div className="error-banner" role="alert">
          <span>{message.error}</span>
          {isLast && (
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={onRegenerate}
            >
              Повторить
            </button>
          )}
        </div>
      )}
      <div className="message-meta">
        {message.status === "stopped" && <span className="muted">остановлено</span>}
        {message.usage !== null && (
          <span className="muted">
            запрос {message.usage.prompt_tokens} · ответ {message.usage.completion_tokens} токенов
          </span>
        )}
        {!streaming && message.content !== "" && (
          <CopyButton
            text={
              message.web === undefined
                ? message.content
                : withSources(message.content, message.web)
            }
          />
        )}
        {isLast && (message.status === "done" || message.status === "stopped") && (
          <button type="button" className="button-secondary" disabled={busy} onClick={onRegenerate}>
            Перегенерировать
          </button>
        )}
      </div>
    </div>
  );
}

export function Message({ message, isLast, busy, onEdit, onRegenerate, renderAssistant }: Props) {
  return message.role === "user" ? (
    <UserBubble message={message} busy={busy} onEdit={onEdit} />
  ) : (
    <AssistantBubble
      message={message}
      isLast={isLast}
      busy={busy}
      onRegenerate={onRegenerate}
      renderAssistant={renderAssistant}
    />
  );
}
