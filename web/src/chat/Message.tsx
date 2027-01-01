import { useState, type ReactNode } from "react";
import { useModelLabel } from "../cloud/label";
import { CopyButton } from "../components/CopyButton";
import { Icon } from "../components/Icon";
import { Markdown } from "./Markdown";
import type { AssistantMessage, ChatMessage, Lookup, UserMessage } from "./state";
import { VariantSwitch } from "./VariantSwitch";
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
  onVariant: (step: number) => void;
  renderAssistant?: RenderAssistant;
}

function UserBubble({
  message,
  busy,
  onEdit,
  onVariant,
}: {
  message: UserMessage;
  busy: boolean;
  onEdit: Props["onEdit"];
  onVariant: Props["onVariant"];
}) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) {
    return (
      <div className="message message-user message-editing">
        <textarea
          aria-label="Изменить сообщение"
          autoFocus
          rows={2}
          value={draft}
          onKeyDown={(event) => {
            if (event.key === "Escape") setDraft(null);
          }}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <div className="message-edit-actions">
          <span className="muted small">Прежний вариант сохранится</span>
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
            Отправить
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="message message-question">
      <div className="message-user">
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
      </div>
      <div className="message-meta">
        <VariantSwitch
          variants={message.variants}
          of="вопроса"
          disabled={busy}
          onStep={onVariant}
        />
        <button
          type="button"
          className="button-icon"
          aria-label="Изменить"
          title="Изменить"
          disabled={busy}
          onClick={() => {
            setDraft(message.text);
          }}
        >
          <Icon name="edit" />
        </button>
      </div>
    </div>
  );
}

function waiting(lookup: Lookup | undefined): string {
  if (lookup === undefined) return "Генерация…";
  return lookup.step === "query" ? "Составляет запрос…" : `Ищет: ${quoted(lookup.queries)}…`;
}

/** Волна из логотипа, пока модель отвечает; слова — для тех, кто её не видит. */
function AnswerWave({ text, visible }: { text: string; visible: boolean }) {
  return (
    <p className="answer-wave muted">
      <svg viewBox="5 5 22 22" aria-hidden="true">
        <path d="M8 20v-8" />
        <path d="M12 23V9" />
        <path d="M16 20v-8" />
        <path d="M20 25V7" />
        <path d="M24 20v-8" />
      </svg>
      <span className={visible ? undefined : "visually-hidden"}>{text}</span>
    </p>
  );
}

function AssistantBubble({
  message,
  isLast,
  busy,
  onRegenerate,
  onVariant,
  renderAssistant,
}: {
  message: AssistantMessage;
  isLast: boolean;
  busy: boolean;
  onRegenerate: () => void;
  onVariant: Props["onVariant"];
  renderAssistant: RenderAssistant | undefined;
}) {
  const streaming = message.status === "streaming";
  const label = useModelLabel();
  const { usage } = message;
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
      {streaming ? (
        <AnswerWave text={waiting(message.lookup)} visible={message.lookup !== undefined} />
      ) : (
        <div className="message-meta">
          {message.model !== null && (
            <span
              className="message-model"
              {...(usage !== null && {
                title: `запрос ${String(usage.prompt_tokens)} · ответ ${String(usage.completion_tokens)} токенов`,
              })}
            >
              {label(message.model)}
            </span>
          )}
          {message.status === "stopped" && <span className="muted">остановлено</span>}
          <VariantSwitch
            variants={message.variants}
            of="ответа"
            disabled={busy}
            onStep={onVariant}
          />
          {message.content !== "" && (
            <CopyButton
              icon
              text={
                message.web === undefined
                  ? message.content
                  : withSources(message.content, message.web)
              }
            />
          )}
          {isLast && message.status !== "error" && (
            <button
              type="button"
              className="button-icon"
              aria-label="Ответить заново"
              title="Ответить заново"
              disabled={busy}
              onClick={onRegenerate}
            >
              <Icon name="again" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function Message({
  message,
  isLast,
  busy,
  onEdit,
  onRegenerate,
  onVariant,
  renderAssistant,
}: Props) {
  return message.role === "user" ? (
    <UserBubble message={message} busy={busy} onEdit={onEdit} onVariant={onVariant} />
  ) : (
    <AssistantBubble
      message={message}
      isLast={isLast}
      busy={busy}
      onRegenerate={onRegenerate}
      onVariant={onVariant}
      renderAssistant={renderAssistant}
    />
  );
}
