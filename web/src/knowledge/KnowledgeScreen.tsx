import { useCallback, useEffect, useState } from "react";
import * as knowledgeApi from "../api/knowledge";
import type { KnowledgeList } from "../api/knowledge";
import { ErrorBanner } from "../components/ErrorBanner";
import { knowledgeHash } from "../route";
import type { Api } from "./deps";
import "./knowledge.css";
import { KnowledgeSidebar } from "./KnowledgeSidebar";
import { PageView } from "./PageView";
import { ProposalView } from "./ProposalView";
import type { Draft } from "./sections";

interface Props {
  list: KnowledgeList | null;
  error: string | null;
  refresh: () => void;
  pageId: string | null;
  proposalId: string | null;
  authRequired: boolean;
  visible: boolean;
  onDirtyChange: (dirty: boolean) => void;
  /** Подмена API в тестах. */
  deps?: Partial<Api>;
}

type Drafts = Readonly<Record<string, { draft: Draft; touched: boolean }>>;

/** База знаний: подтверждение предложений агентов и принятые страницы (этап 18). */
export function KnowledgeScreen({
  list,
  error,
  refresh,
  pageId,
  proposalId,
  authRequired,
  visible,
  onDirtyChange,
  deps,
}: Props) {
  const [api] = useState<Api>(() => ({ ...knowledgeApi, ...deps }));
  const [drafts, setDrafts] = useState<Drafts>({});
  // чего больше нет: сообщение держится, пока не открыто другое
  const [gone, setGone] = useState<string | null>(null);
  const openId = proposalId ?? pageId;

  const dirty = Object.values(drafts).some(({ touched }) => touched);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const onDraft = useCallback(
    (draft: Draft | null, touched = true) => {
      if (openId === null) return;
      setDrafts((current) => {
        const { [openId]: _, ...rest } = current;
        return draft === null ? rest : { ...rest, [openId]: { draft, touched } };
      });
    },
    [openId],
  );

  const onGone = useCallback(() => {
    setGone(openId);
    // сохранять форму больше некуда
    onDraft(null);
    refresh();
  }, [openId, onDraft, refresh]);

  const leave = () => {
    refresh();
    window.location.hash = "knowledge";
  };

  const draft = openId === null ? null : (drafts[openId]?.draft ?? null);

  const content = () => {
    if (openId !== null && gone === openId) {
      return <p>Предложения или страницы больше нет: возможно, их удалили или уже приняли.</p>;
    }
    if (proposalId !== null) {
      return (
        <ProposalView
          key={proposalId}
          id={proposalId}
          api={api}
          draft={draft}
          onDraft={onDraft}
          onAccepted={(page) => {
            refresh();
            window.location.hash = knowledgeHash(page.id);
          }}
          onRejected={leave}
          onGone={onGone}
        />
      );
    }
    if (pageId !== null) {
      return (
        <PageView
          key={pageId}
          id={pageId}
          api={api}
          visible={visible}
          listed={list?.pages.find((page) => page.id === pageId)?.revision ?? null}
          draft={draft}
          onDraft={onDraft}
          onChanged={refresh}
          onDeleted={leave}
          onGone={onGone}
        />
      );
    }
    if (list === null) return error === null ? <p className="muted">Загрузка…</p> : null;
    if (list.pages.length + list.proposals.length > 0) {
      return <p className="muted">Выберите предложение или страницу.</p>;
    }
    return (
      <div className="history-empty">
        <p className="history-empty-title">В базе знаний пока пусто</p>
        <p className="muted">
          Здесь хранятся решения проблем. Агент, например Claude Code, предлагает страницу, вы её
          подтверждаете, и другие модели, в том числе локальные, находят готовое решение. Как
          подключить агента — вкладка <a href="#connect">Подключение</a>.
        </p>
      </div>
    );
  };

  return (
    <div className="stack">
      {error !== null && <ErrorBanner message={error} onRetry={refresh} />}
      <div
        className={[
          "knowledge",
          ...(list !== null && list.pages.length + list.proposals.length > 0
            ? ["knowledge-with-side"]
            : []),
          ...(openId === null ? [] : ["knowledge-open"]),
        ].join(" ")}
      >
        {list !== null && <KnowledgeSidebar list={list} activeId={openId} />}
        <div className="knowledge-main">
          {openId !== null && (
            <p className="knowledge-back">
              <a href="#knowledge">← К списку</a>
            </p>
          )}
          {content()}
        </div>
      </div>
      {!authRequired && (
        <p className="muted small knowledge-open-note">
          Портал открыт без ключа: предложить страницу может любой в вашей сети. Ключ задаётся в
          AIGW_API_KEY на сервере.
        </p>
      )}
    </div>
  );
}
