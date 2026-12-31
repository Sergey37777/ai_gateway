import { useCallback, useRef, useState } from "react";
import type { Segment, Word } from "../api/types";
import { useFollowEnd } from "../chat/useFollowEnd";
import { SegmentRow } from "../transcribe/SegmentRow";
import { usePolling } from "./poll";

interface Props {
  id: string;
  /** Распознавание идёт; закончилось — текст остаётся на месте, пока грузится результат. */
  running: boolean;
  getPartial: (id: string, after: number) => Promise<Segment[]>;
}

const INTERVAL = 1000;
const NO_WORDS: readonly Word[] = [];
const noSeek = () => {
  // плеера ещё нет
};

/**
 * Текст по ходу распознавания: новые строки дописываются снизу. Новый запуск — новый `key`:
 * после повтора сервер начинает текст сначала.
 */
export function LiveTranscript({ id, running, getPartial }: Props) {
  const [segments, setSegments] = useState<readonly Segment[]>([]);
  const endRef = useRef<HTMLLIElement>(null);
  const count = segments.length;

  // сбой одного запроса не страшен: следующий спросит с того же места
  const fetchMore = useCallback(async () => {
    const more = await getPartial(id, count);
    if (more.length > 0) setSegments((prev) => [...prev.slice(0, count), ...more]);
  }, [count, getPartial, id]);
  usePolling(fetchMore, INTERVAL, running);
  useFollowEnd(endRef);

  // пустой контейнер уже на месте: прокрутка следует за текстом с первой строки
  return (
    <section
      className="live-transcript"
      aria-label="Распознанный текст"
      tabIndex={0}
      hidden={count === 0}
    >
      <ol className="segments">
        {segments.map((segment) => (
          <SegmentRow
            key={segment.id}
            segment={segment}
            words={NO_WORDS}
            active={false}
            activeWord={null}
            seekable={false}
            onSeek={noSeek}
            from={0}
          />
        ))}
        <li ref={endRef} aria-hidden="true" />
      </ol>
    </section>
  );
}
