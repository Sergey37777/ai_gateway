import { useCallback, useEffect, useState } from "react";
import { userMessage } from "../api/errors";
import type { KnowledgePage } from "../api/knowledge";
import { ErrorBanner } from "../components/ErrorBanner";
import { DocumentView } from "../documents/DocumentView";
import { formatDate } from "../history/format";
import { ProjectSelect } from "../projects/ProjectSelect";
import { Changes } from "./Changes";
import { isConflict, isGone, type Api, type DraftProps } from "./deps";
import { Missing } from "./Missing";
import { PageForm } from "./PageForm";
import { draftOf, problems, textOf } from "./sections";

const INDEX_POLL = 15_000;

interface Props extends DraftProps {
  id: string;
  api: Api;
  visible: boolean;
  /** Версия в списке: новее открытой — страницу перечитать. */
  listed: number | null;
  onChanged: () => void;
  onDeleted: () => void;
  onGone: () => void;
}

interface OldText {
  revision: number;
  text: string;
}

/** Принятая страница: текст, правка, проект и версии. */
export function PageView({
  id,
  api,
  visible,
  listed,
  draft,
  onDraft,
  onChanged,
  onDeleted,
  onGone,
}: Props) {
  const [page, setPage] = useState<KnowledgePage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [old, setOld] = useState<OldText | null>(null);
  const [now] = useState(() => new Date());

  const fail = useCallback(
    (e: unknown) => {
      if (isGone(e)) onGone();
      else setError(userMessage(e));
    },
    [onGone],
  );

  const load = useCallback(() => {
    api.getPage(id).then(setPage, fail);
  }, [api, id, fail]);

  useEffect(() => {
    load();
  }, [load]);

  const newer = page !== null && listed !== null && listed > page.revision;
  useEffect(() => {
    if (newer) load();
  }, [newer, load]);

  const waiting = page !== null && !page.searchable && visible;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = window.setInterval(() => {
      // сбой не показываем: это лишь отметка «в поиске»
      api.getPage(id).then(setPage, () => undefined);
    }, INDEX_POLL);
    return () => {
      window.clearInterval(timer);
    };
  }, [waiting, api, id]);

  if (page === null) {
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

  // страницу изменили после начала правки: сохранить можно, но видя, что заменяется
  const stale = draft !== null && draft.revision !== page.revision;

  /** Изменение страницы: новая — на экран, список — заново. */
  const change = (action: Promise<KnowledgePage>, after?: () => void) => {
    setBusy(true);
    setError(null);
    action
      .then(
        (next) => {
          setPage(next);
          setConflict(false);
          setOld(null);
          after?.();
          onChanged();
        },
        (e: unknown) => {
          if (!isConflict(e)) {
            fail(e);
            return;
          }
          setConflict(true);
          load();
        },
      )
      .finally(() => {
        setBusy(false);
      });
  };

  const remove = () => {
    if (!window.confirm(`Удалить страницу «${page.title}» со всеми версиями?`)) return;
    setBusy(true);
    setError(null);
    api.deletePage(id).then(
      () => {
        onDraft(null);
        onDeleted();
      },
      (e: unknown) => {
        setBusy(false);
        fail(e);
      },
    );
  };

  const show = (revision: number) => {
    setError(null);
    api.getVersion(id, revision).then(({ text }) => {
      setOld({ revision, text });
    }, fail);
  };

  const restore = (revision: number) => {
    if (!window.confirm(`Вернуть версию ${String(revision)}? Нынешняя останется в списке.`)) return;
    change(api.restoreVersion(id, page.revision, revision));
  };

  return (
    <article className="stack">
      <header className="row knowledge-head">
        <div>
          <h2 className="chat-title">{page.title}</h2>
          <p className="muted small">
            Версия {page.revision} · {formatDate(page.updated_at, now)}
            {!page.searchable && " · ещё не в поиске: обычно это до минуты"}
          </p>
        </div>
        {draft === null && (
          <div className="row">
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => {
                onDraft({ ...draftOf(page), revision: page.revision }, false);
              }}
            >
              Изменить
            </button>
            <button type="button" className="button-secondary" disabled={busy} onClick={remove}>
              Удалить
            </button>
          </div>
        )}
      </header>
      {error !== null && <ErrorBanner message={error} />}
      {(conflict || stale) && (
        <p className="knowledge-note">
          Страницу изменили в другом месте, она загружена заново.
          {draft !== null &&
            " Ниже — чем ваш текст отличается от неё: при сохранении он её заменит."}
        </p>
      )}

      {draft === null ? (
        <>
          <DocumentView text={page.text} format="markdown" />
          <Missing sections={page.sections} />
        </>
      ) : (
        <>
          <PageForm draft={draft} onChange={onDraft} />
          {stale && <Changes before={draftOf(page)} after={draft} />}
          <div className="row">
            <button
              type="button"
              disabled={busy || problems(draft).length > 0}
              onClick={() => {
                change(api.savePage(id, page.revision, textOf(draft)), () => {
                  onDraft(null);
                });
              }}
            >
              Сохранить
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={busy}
              onClick={() => {
                setConflict(false);
                onDraft(null);
              }}
            >
              Отменить
            </button>
          </div>
        </>
      )}

      <footer className="stack knowledge-decision">
        <ProjectSelect
          id={`project-${id}`}
          value={page.project}
          disabled={busy}
          onChange={(project) => {
            change(api.setPageProject(id, project));
          }}
        />
        <div>
          <h3 id={`versions-${id}`}>Версии</h3>
          <ul className="knowledge-versions" aria-labelledby={`versions-${id}`}>
            {page.versions.map(({ revision, author, reason, created_at: at }) => (
              <li key={revision}>
                <span>
                  {revision}. {author === "" ? "вы" : author}, {formatDate(at, now)}
                  {reason !== "" && ` — ${reason}`}
                </span>
                {revision !== page.revision && (
                  <button
                    type="button"
                    className="button-link"
                    aria-label={`Показать версию ${String(revision)}`}
                    onClick={() => {
                      show(revision);
                    }}
                  >
                    Показать
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
        {old !== null && (
          <section className="sheet" aria-label={`Версия ${String(old.revision)}`}>
            <DocumentView text={old.text} format="markdown" />
            <div className="row">
              <button
                type="button"
                disabled={busy || draft !== null}
                onClick={() => {
                  restore(old.revision);
                }}
              >
                Вернуть версию {old.revision}
              </button>
              <button
                type="button"
                className="button-secondary"
                onClick={() => {
                  setOld(null);
                }}
              >
                Скрыть
              </button>
            </div>
          </section>
        )}
      </footer>
    </article>
  );
}
