import { useCallback, useEffect, useState } from "react";
import { userMessage } from "../api/errors";
import type { KnowledgePage, KnowledgeProposal } from "../api/knowledge";
import { ErrorBanner } from "../components/ErrorBanner";
import { DocumentView } from "../documents/DocumentView";
import { formatDate } from "../history/format";
import { ProjectSelect } from "../projects/ProjectSelect";
import { knowledgeHash } from "../route";
import { Changes } from "./Changes";
import { isConflict, isGone, type Api, type DraftProps } from "./deps";
import { Missing } from "./Missing";
import { PageForm } from "./PageForm";
import { draftOf, labelOf, problems, textOf } from "./sections";
import { useWarnings } from "./useWarnings";

interface Props extends DraftProps {
  id: string;
  api: Api;
  /** Принято: показать страницу. */
  onAccepted: (page: KnowledgePage) => void;
  onRejected: () => void;
  /** Предложения или его страницы больше нет. */
  onGone: () => void;
}

/** Предложение агента: новая страница целиком или изменения к прежней. */
export function ProposalView({ id, api, draft, onDraft, onAccepted, onRejected, onGone }: Props) {
  const [item, setItem] = useState<KnowledgeProposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [project, setProject] = useState<string | null>(null);
  const [now] = useState(() => new Date());

  const warnings = useWarnings(item, draft, api.checkSecrets);

  const fail = useCallback(
    (e: unknown) => {
      if (isGone(e)) onGone();
      else setError(userMessage(e));
    },
    [onGone],
  );

  const load = useCallback(() => {
    api.getProposal(id).then(setItem, fail);
  }, [api, id, fail]);

  useEffect(() => {
    load();
  }, [load]);

  if (item === null) {
    return error === null ? (
      <p className="muted">Загрузка…</p>
    ) : (
      <ErrorBanner
        message={error}
        onRetry={() => {
          setError(null);
          load();
        }}
      />
    );
  }

  const { page } = item;
  const proposed = draftOf(item);
  const current = draft ?? proposed;

  const accept = () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    api
      .acceptProposal(id, page?.revision ?? null, textOf(current), page === null ? project : null)
      .then(
        (accepted) => {
          onDraft(null);
          onAccepted(accepted);
        },
        (e: unknown) => {
          setBusy(false);
          if (!isConflict(e)) {
            fail(e);
            return;
          }
          setNotice("Страница только что изменилась. Сверьте изменения и примите ещё раз.");
          load();
        },
      );
  };

  const reject = () => {
    if (!window.confirm("Отклонить предложение? Оно удалится совсем.")) return;
    setBusy(true);
    setError(null);
    api.rejectProposal(id).then(
      () => {
        onDraft(null);
        onRejected();
      },
      (e: unknown) => {
        setBusy(false);
        fail(e);
      },
    );
  };

  return (
    <article className="stack">
      <header>
        <h2 className="chat-title">{item.title}</h2>
        <p className="muted small">
          {page === null ? "Новая страница" : "Дополнение"} ·{" "}
          {item.author === "" ? "автор не указан" : `${item.author} (по словам агента)`} ·{" "}
          {formatDate(item.created_at, now)}
          {page !== null && (
            <>
              {" · "}
              <a href={knowledgeHash(page.id)}>нынешняя страница</a>
            </>
          )}
        </p>
        {item.reason !== "" && <p>Зачем: {item.reason}</p>}
      </header>
      {warnings.length > 0 && (
        <p className="knowledge-warning" role="alert">
          Есть похожее на пароль или ключ: {warnings.map((s) => `«${labelOf(s)}»`).join(", ")}.
          Уберите его перед тем, как принять.
        </p>
      )}
      {item.similar.length > 0 && (
        <p>
          Похоже на:{" "}
          {item.similar.map((other, index) => (
            <span key={other.id}>
              {index > 0 && ", "}
              <a href={knowledgeHash(other.id)}>{other.title}</a>
            </span>
          ))}
        </p>
      )}
      {page !== null && page.revision !== item.base_revision && (
        <p className="knowledge-note">
          Страница изменилась после предложения: ниже отличия от нынешнего текста.
        </p>
      )}
      {notice !== null && <p className="knowledge-note">{notice}</p>}
      {error !== null && <ErrorBanner message={error} />}

      {draft !== null && <PageForm draft={draft} onChange={onDraft} />}
      {page !== null && <Changes before={draftOf(page)} after={current} />}
      {page !== null && draft === null && (
        <details>
          <summary>Страница целиком после принятия</summary>
          <DocumentView text={item.text} format="markdown" />
        </details>
      )}
      {page === null && draft === null && <DocumentView text={item.text} format="markdown" />}
      <Missing sections={textOf(current).sections} />

      <footer className="stack knowledge-decision">
        {page === null && (
          <ProjectSelect id={`project-${id}`} value={project} onChange={setProject} />
        )}
        <div className="row">
          <button type="button" disabled={busy || problems(current).length > 0} onClick={accept}>
            Принять
          </button>
          {draft === null ? (
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => {
                onDraft(proposed, false);
              }}
            >
              Исправить
            </button>
          ) : (
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => {
                onDraft(null);
              }}
            >
              Отменить правку
            </button>
          )}
          <button type="button" className="button-secondary" disabled={busy} onClick={reject}>
            Отклонить
          </button>
        </div>
        <p className="muted small">
          После подтверждения страницу сможет прочитать любой подключённый агент, в том числе с
          облачной моделью.
        </p>
      </footer>
    </article>
  );
}
