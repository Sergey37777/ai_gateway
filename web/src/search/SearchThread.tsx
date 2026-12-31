import { useState } from "react";
import type { AnswerSource, Conversation, UiModel } from "../api/types";
import { AnswerThread, type AnswerDeps, type Opened } from "../chat/AnswerThread";
import { Markdown } from "../chat/Markdown";
import type { ChatSettings } from "../chat/request";
import { hitHash } from "../route";
import { linkCitations } from "./citations";
import { HitCard } from "./HitCard";
import { buildSearchRequest } from "./request";

interface Props {
  opened: Opened;
  /** Фрагменты нового вопроса; у сохранённого придут вместе с ним. */
  sources: AnswerSource[];
  settings: ChatSettings;
  models: UiModel[];
  deps: AnswerDeps;
  /** Указания проекта, по которому спрашивают. */
  instructions: string;
  onBack: () => void;
  onChanged: () => void;
  onCreated: (conversation: Conversation) => void;
}

const LABELS = {
  back: "← К поиску",
  cloud: "найденные фрагменты",
  unfit: "фрагменты не поместятся",
  unfitNote:
    "Фрагменты не помещаются в окно этой модели: ответ будет неполным. Выберите другую модель или " +
    "задайте вопрос заново.",
};

/** Ответ модели по архиву: номера фрагментов — ссылки, под ответом — сами источники (этап 11). */
export function SearchThread({ sources: initial, ...rest }: Props) {
  const [sources, setSources] = useState(initial);
  const [now] = useState(() => new Date());
  const links = sources.map((source) => (source.deleted === true ? null : hitHash(source)));
  return (
    <div className="stack">
      <div className="sheet search-answer">
        <AnswerThread
          {...rest}
          labels={LABELS}
          buildBody={buildSearchRequest}
          link={(context) => ({
            search: { context, sources },
          })}
          renderAnswer={(text) => <Markdown text={linkCitations(text, links)} />}
          onLink={(href) => {
            if (!links.includes(href)) return false;
            window.location.hash = href;
            return true;
          }}
          onLoaded={(conversation) => {
            setSources(conversation.sources ?? []);
          }}
          renderNote={() => (
            <p className="muted small">
              Уточнения идут по тем же фрагментам. Для другой темы задайте новый вопрос.
            </p>
          )}
        />
      </div>
      {sources.length > 0 && (
        <section aria-label="Источники">
          <h3 className="search-heading">Источники</h3>
          <ol className="history-list">
            {sources.map((source, index) => (
              // источники ответа не меняются: номер — их имя
              // oxlint-disable-next-line react/no-array-index-key
              <li key={index}>
                <HitCard
                  hit={source}
                  now={now}
                  number={index + 1}
                  deleted={source.deleted === true}
                />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
