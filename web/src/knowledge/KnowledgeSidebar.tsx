import { useState } from "react";
import type { KnowledgeList } from "../api/knowledge";
import { formatDate } from "../history/format";
import { ProjectSelect } from "../projects/ProjectSelect";
import { knowledgeHash, proposalHash } from "../route";

interface Props {
  list: KnowledgeList;
  activeId: string | null;
}

/** Предложения, которые ждут решения, и принятые страницы. */
export function KnowledgeSidebar({ list, activeId }: Props) {
  const [query, setQuery] = useState("");
  const [project, setProject] = useState<string | null>(null);
  const [now] = useState(() => new Date());
  const wanted = query.trim().toLowerCase();
  const pages = list.pages.filter(
    (page) =>
      page.title.toLowerCase().includes(wanted) && (project === null || page.project === project),
  );
  const link = (id: string, href: string, title: string, note: string) => (
    <li key={id}>
      <a className="history-item" href={href} {...(id === activeId && { "aria-current": "page" })}>
        <span className="history-title">{title}</span>
        <span className="history-meta">{note}</span>
      </a>
    </li>
  );
  return (
    <nav className="stack knowledge-side" aria-label="База знаний">
      {list.proposals.length > 0 && (
        <section>
          <h2 className="knowledge-side-title" id="knowledge-waiting">
            Ждут подтверждения
          </h2>
          <ul className="history-list" aria-labelledby="knowledge-waiting">
            {list.proposals.map(({ id, page, title, author, created_at: at }) =>
              link(
                id,
                proposalHash(id),
                title,
                [page === null ? "Новая" : "Дополнение", author, formatDate(at, now)]
                  .filter((part) => part !== "")
                  .join(" · "),
              ),
            )}
          </ul>
        </section>
      )}
      {list.pages.length > 0 && (
        <section className="stack">
          <h2 className="knowledge-side-title" id="knowledge-pages">
            Страницы
          </h2>
          <input
            type="search"
            aria-label="Найти по названию"
            placeholder="Найти по названию"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          <ProjectSelect
            value={project}
            onChange={setProject}
            none="Все проекты"
            label="Проект страниц"
          />
          {pages.length === 0 ? (
            <p className="muted">Таких страниц нет</p>
          ) : (
            <ul className="history-list" aria-labelledby="knowledge-pages">
              {pages.map(({ id, title, updated_at: at }) =>
                link(id, knowledgeHash(id), title, formatDate(at, now)),
              )}
            </ul>
          )}
        </section>
      )}
    </nav>
  );
}
