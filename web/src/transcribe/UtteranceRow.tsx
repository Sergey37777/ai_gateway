import { memo } from "react";
import { EditButton } from "./EditButton";
import { formatClock } from "./exports";
import type { EditableLine } from "./lines";
import { speakerColor, type Utterance } from "./speakers";

interface Props {
  utterance: Utterance;
  name: string;
  active: boolean;
  /** Индекс подсвеченного слова внутри реплики. */
  activeWord: number | null;
  seekable: boolean;
  onSeek: (time: number) => void;
  onEdit?: ((line: EditableLine) => void) | undefined;
}

/**
 * Реплика спикера: цветная метка с именем, таймкод-кнопка и слова (клик по слову ловит список
 * через `data-start`, как у сегментов). Мемоизирована: при воспроизведении перерисовываются
 * только бывшая и новая активные.
 */
export const UtteranceRow = memo(function UtteranceRow({
  utterance,
  name,
  active,
  activeWord,
  seekable,
  onSeek,
  onEdit,
}: Props) {
  const color = `speaker-c${String(speakerColor(utterance.speaker))}`;
  const time = (
    <span className="timestamp">
      <span className="visually-hidden">[</span>
      {formatClock(utterance.start)}
      <span className="visually-hidden">]</span>
    </span>
  );
  return (
    <li className={`segment utterance ${color}${active ? " segment-active" : ""}`}>
      {seekable ? (
        <button
          type="button"
          className="segment-time"
          title="Перемотать сюда; можно нажать и на слово"
          onClick={() => {
            onSeek(utterance.start);
          }}
        >
          {time}
        </button>
      ) : (
        <span className="segment-time">{time}</span>
      )}
      <span className="segment-text">
        <span className="utterance-speaker">{name}</span>
        {utterance.words.length === 0
          ? utterance.text
          : utterance.words.map((word, index) => (
              <span
                key={`${String(word.start)}-${String(index)}`}
                className={index === activeWord ? "word word-active" : "word"}
                data-start={seekable ? String(word.start) : undefined}
              >
                {index === 0 ? word.word.trimStart() : word.word}
              </span>
            ))}
      </span>
      {/* реплика без слов собрана из сегментов — править её можно только в «Сегментах» */}
      {onEdit !== undefined && utterance.words.length > 0 && (
        <EditButton
          target={{ words: [utterance.from, utterance.from + utterance.words.length] }}
          start={utterance.start}
          text={utterance.text}
          onEdit={onEdit}
        />
      )}
    </li>
  );
});
