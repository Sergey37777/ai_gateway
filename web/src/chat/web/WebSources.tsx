import { useMemo } from "react";
import type { WebAnswer } from "../../api/types";
import { linkCitations } from "../../search/citations";
import { Markdown } from "../Markdown";
import { webLinks } from "./request";
import { pageDay, quoted } from "./text";

/** Ответ по интернету: номера страниц — ссылки на них, прочие адреса — текст. */
export function WebMarkdown({ text, web }: { text: string; web: WebAnswer }) {
  const links = useMemo(() => webLinks(web.sources), [web.sources]);
  // страница может уговорить модель дописать ссылку с текстом диалога: нажимаются только источники
  const trusted = useMemo(() => new Set(links), [links]);
  return <Markdown text={linkCitations(text, links)} trusted={trusted} />;
}

/** Что искали и какие страницы нашли (этап 19). */
export function WebSources({ web }: { web: WebAnswer }) {
  const read = web.sources.filter((source) => source.full).length;
  const count =
    web.found === undefined
      ? ""
      : ` · найдено страниц: ${String(web.found)}, прочитано: ${String(read)}`;
  return (
    <section className="web-sources" aria-label="Источники">
      <p className="muted">Искали: {quoted(web.queries) + count}</p>
      <ol>
        {web.sources.map((source) => (
          <li key={source.url}>
            <a href={source.url} target="_blank" rel="noreferrer">
              {source.title}
            </a>
            <span className="muted">
              {" "}
              {source.site}
              {source.date !== null && ` · ${pageDay(source.date)}`}
              {!source.full && " · только описание"}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
