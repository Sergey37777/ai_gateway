import type { UiModel } from "../api/types";
import { AnswerThread, type AnswerDeps, type Opened } from "../chat/AnswerThread";
import { Markdown } from "../chat/Markdown";
import type { ChatSettings } from "../chat/request";
import { buildRecordRequest, isNotes } from "./request";
import { linkedTime, linkTimecodes } from "./timecodes";

export type { Opened, AnswerDeps as RecordDeps };

interface Props {
  record: { id: string; title: string; duration: number };
  opened: Opened;
  settings: ChatSettings;
  models: UiModel[];
  deps: AnswerDeps;
  /** Указания проекта записи. */
  instructions: string;
  /** Перемотка плеера; `null` — плеера нет. */
  onSeek: ((time: number) => void) | null;
  onBack: () => void;
  /** Диалог создан, изменён или удалён — список вопросов устарел. */
  onChanged: () => void;
}

const LABELS = {
  back: "← Все вопросы",
  cloud: "расшифровка",
  unfit: "запись не поместится",
  unfitNote:
    "Запись не помещается в окно этой модели: ответ будет неполным. Выберите другую модель или " +
    "задайте вопрос заново.",
};

/** Один вопрос к записи: таймкоды в ответах — ссылки, которые перематывают плеер. */
export function RecordThread({ record, onSeek, ...rest }: Props) {
  return (
    <AnswerThread
      {...rest}
      labels={LABELS}
      buildBody={(history, settings, context) =>
        buildRecordRequest(history, settings, { title: record.title, context })
      }
      link={(context) => ({ transcription: { id: record.id, context } })}
      renderAnswer={(text) => (
        <Markdown text={onSeek === null ? text : linkTimecodes(text, record.duration)} />
      )}
      onLink={(href) => {
        const time = linkedTime(href);
        if (time !== null) onSeek?.(time);
        return time !== null;
      }}
      renderNote={(context) =>
        isNotes(context) && (
          <p className="muted small">
            Запись длинная: модель отвечает по своим заметкам, а не по полному тексту — точные слова
            проверяйте в расшифровке.
          </p>
        )
      }
    />
  );
}
