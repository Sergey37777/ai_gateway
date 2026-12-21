import { memo } from "react";
import { formatClock } from "./exports";
import { speakerColor, type Utterance } from "./speakers";

interface Props {
  utterance: Utterance;
  name: string;
  active: boolean;
  /** Индекс подсвеченного слова внутри реплики. */
  activeWord: number | null;
  seekable: boolean;
  onSeek: (time: number) => void;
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
    </li>
  );
});
