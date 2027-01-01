import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react";
import type { Transcription } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { Segments } from "../components/Segments";
import { LineEditor } from "./LineEditor";
import { targetKey, wordOffsets } from "./lines";
import { speakerText } from "./exports";
import { SegmentRow } from "./SegmentRow";
import { SpeakerLegend } from "./SpeakerLegend";
import { buildUtterances, speakerColor, speakerName } from "./speakers";
import { useLineEditor, type SaveLine } from "./useLineEditor";
import { UtteranceRow } from "./UtteranceRow";
import { activeIndex, groupWords } from "./words";

interface Props {
  result: Transcription;
  /** Открыть на этой секунде: строка подсвечена, плеер стоит на ней и молчит. */
  startAt?: number | null;
  /** Что играть: исходный файл (свежая загрузка) или Opus из истории; `null` — аудио нет. */
  media: Blob | null;
  video: boolean;
  /** Переименование спикера; без него имена в легенде не редактируются. */
  onRenameSpeaker?: (label: string, name: string) => void;
  /** Сохранение исправленной строки; без него текст только для чтения. */
  onEditLine?: SaveLine;
  /** Открыта ли сейчас правка строки: пока открыта, исходный текст не возвращают. */
  onEditing?: (editing: boolean) => void;
  /** Перечитать запись после конфликта правок. */
  onReload?: () => void;
  /** Сюда кладётся переход к месту записи — для таймкодов в ответах модели и задачах. */
  seekRef?: RefObject<((time: number) => void) | null>;
}

type View = "utterances" | "segments" | "plain";

const SEGMENTS = { id: "segments", label: "Сегменты" } as const;
const PLAIN = { id: "plain", label: "Сплошной текст" } as const;
const VIEWS = [SEGMENTS, PLAIN] as const;
const SPEAKER_VIEWS = [{ id: "utterances", label: "Реплики" }, SEGMENTS, PLAIN] as const;

/** Расшифровка: плеер, спикеры и текст — по репликам, сегментам или сплошной. */
export function TranscriptView({
  result,
  startAt = null,
  media,
  video,
  onRenameSpeaker,
  onEditLine,
  onEditing,
  onReload,
  seekRef,
}: Props) {
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [playerFailed, setPlayerFailed] = useState(false);
  const seekable = media !== null && !playerFailed;
  const groups = useMemo(() => groupWords(result.segments, result.words), [result]);
  const utterances = useMemo(() => buildUtterances(result), [result]);
  const diarized = result.speakers !== null && utterances.length > 0;
  const [chosen, setView] = useState<View>("utterances");
  const view = chosen === "utterances" && !diarized ? "segments" : chosen;
  const showUtterances = view === "utterances";
  const [active, setActive] = useState<{ segment: number; word: number | null } | null>(() => {
    if (startAt === null) return null;
    // место может прийтись на паузу — тогда следующая строка
    const segment = (diarized ? utterances : result.segments).findIndex((r) => r.end > startAt);
    return segment < 0 ? null : { segment, word: null };
  });
  // переход к месту из ответа модели: строка показывается, даже если её вид был сплошным
  const [jump, setJump] = useState<{ time: number } | null>(null);
  const names = result.speakers?.names ?? {};
  const offsets = useMemo(() => wordOffsets(groups), [groups]);
  const editor = useLineEditor(result, onEditLine);
  const { edit, closedKey } = editor;
  const editKey = edit === null ? null : targetKey(edit.target);
  const onEdit = onEditLine === undefined ? undefined : editor.open;
  const listRef = useRef<HTMLOListElement>(null);
  const editing = edit !== null;
  useEffect(() => {
    onEditing?.(editing);
  }, [editing, onEditing]);
  // правка закрыта — фокус возвращается на её строку, а не теряется вместе с полем
  useEffect(() => {
    if (editKey !== null || closedKey === null) return;
    listRef.current?.querySelector<HTMLElement>(`[data-edit="${closedKey}"]`)?.focus();
  }, [editKey, closedKey]);
  const text = (speakerText(result) ?? result.text).trim();

  // object URL не читает файл в память (важно для видео на гигабайты); src ставится напрямую,
  // чтобы URL жил ровно столько, сколько элемент
  useEffect(() => {
    const element = mediaRef.current;
    if (element === null || media === null) return undefined;
    const url = URL.createObjectURL(media);
    element.src = url;
    if (startAt !== null) element.currentTime = startAt;
    return () => {
      element.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [media, startAt]);

  useEffect(() => {
    if (startAt === null && jump === null) return;
    const row = listRef.current?.querySelector(".segment-active");
    // в jsdom scrollIntoView нет
    if (typeof row?.scrollIntoView === "function") row.scrollIntoView({ block: "center" });
  }, [startAt, jump]);

  // стабильная ссылка: строки сегментов мемоизированы
  const seek = useCallback(
    (start: number) => {
      const element = mediaRef.current;
      if (element === null || !seekable) return;
      element.currentTime = start;
      element.play().catch(() => {
        // автовоспроизведение запрещено — пользователь нажмёт play сам
      });
    },
    [seekable],
  );

  useEffect(() => {
    if (seekRef === undefined) return undefined;
    seekRef.current = (time) => {
      const rows = diarized ? utterances : result.segments;
      const segment = rows.findIndex((row) => row.end > time);
      setView("utterances");
      setActive(segment < 0 ? null : { segment, word: null });
      setJump({ time });
      seek(time);
    };
    return () => {
      seekRef.current = null;
    };
  }, [seekRef, seek, diarized, utterances, result]);

  const onTimeUpdate = () => {
    const time = mediaRef.current?.currentTime ?? 0;
    // в режиме реплик «segment» — индекс реплики, слова — внутри неё
    const rows = showUtterances ? utterances : result.segments;
    const segment = activeIndex(rows, time);
    const words = showUtterances ? (utterances[segment ?? -1]?.words ?? []) : groups[segment ?? -1];
    const word = segment === null ? null : activeIndex(words ?? [], time);
    setActive((prev) =>
      prev?.segment === segment && prev.word === word
        ? prev
        : segment === null
          ? null
          : { segment, word },
    );
  };

  // клик по слову: один обработчик на весь список вместо десятков тысяч
  const onWordClick = (event: MouseEvent<HTMLOListElement>) => {
    if (!(event.target instanceof Element)) return;
    const start = event.target.closest("[data-start]")?.getAttribute("data-start");
    if (start !== null && start !== undefined) seek(Number(start));
  };

  const empty = result.text.trim() === "" && result.segments.length === 0;
  const mediaProps = {
    ref: mediaRef,
    controls: true,
    preload: "metadata" as const,
    onTimeUpdate,
    onError: () => {
      setPlayerFailed(true);
    },
  };

  const lineEditor = (name?: string, className?: string) =>
    edit === null ? null : (
      <LineEditor
        key={editKey}
        edit={edit}
        editor={editor}
        {...(name !== undefined && { name })}
        {...(className !== undefined && { className })}
        {...(onReload !== undefined && { onReload })}
      />
    );
  const rows = view === "plain" ? [] : result.segments;
  const rowKeys = showUtterances
    ? utterances.map((u) => targetKey({ words: [u.from, u.from + u.words.length] }))
    : rows.map((segment, index) => {
        const from = offsets[index] ?? 0;
        const count = groups[index]?.length ?? 0;
        return targetKey(count === 0 ? { segment: segment.id } : { words: [from, from + count] });
      });

  return (
    <div className="transcript">
      <div className="transcript-player">
        {media !== null &&
          !playerFailed &&
          (video ? (
            <video className="player player-video" {...mediaProps} />
          ) : (
            <audio className="player" {...mediaProps} />
          ))}
        {media === null && <p className="muted small">Аудио для этой записи не сохранилось</p>}
        {playerFailed && <p className="muted small">Браузер не может воспроизвести этот файл</p>}
      </div>
      {empty ? (
        <p className="sheet muted">Речь не распознана</p>
      ) : (
        <section className="sheet transcript-sheet" aria-label="Расшифровка">
          {result.speakers !== null && diarized && (
            <SpeakerLegend
              speakers={result.speakers}
              {...(onRenameSpeaker !== undefined && { onRename: onRenameSpeaker })}
            />
          )}
          <div className="transcript-bar">
            <Segments<View>
              label="Вид расшифровки"
              options={diarized ? SPEAKER_VIEWS : VIEWS}
              value={view}
              onChange={(next) => {
                setView(next);
                setActive(null);
              }}
            />
            {result.edited && <span className="muted small">Текст исправлен</span>}
            <CopyButton text={text} icon />
          </div>
          {(view !== "plain" || editing) && (
            <ol className="segments" ref={listRef} onClick={onWordClick}>
              {/* строки перестроились (другой вид, пришла разметка) — черновик не пропадает */}
              {editKey !== null && !rowKeys.includes(editKey) && lineEditor()}
              {showUtterances
                ? utterances.map((utterance, index) =>
                    rowKeys[index] === editKey ? (
                      lineEditor(
                        speakerName(utterance.speaker, names),
                        `utterance speaker-c${String(speakerColor(utterance.speaker))}`,
                      )
                    ) : (
                      <UtteranceRow
                        key={`${String(utterance.start)}-${String(index)}`}
                        utterance={utterance}
                        name={speakerName(utterance.speaker, names)}
                        active={active?.segment === index}
                        activeWord={active?.segment === index ? active.word : null}
                        seekable={seekable}
                        onSeek={seek}
                        onEdit={onEdit}
                      />
                    ),
                  )
                : rows.map((segment, index) =>
                    rowKeys[index] === editKey ? (
                      lineEditor()
                    ) : (
                      <SegmentRow
                        key={segment.id}
                        segment={segment}
                        words={groups[index] ?? []}
                        active={active?.segment === index}
                        activeWord={active?.segment === index ? active.word : null}
                        seekable={seekable}
                        onSeek={seek}
                        from={offsets[index] ?? 0}
                        // в записи со словами правят слова: у сегмента без них адреса нет
                        onEdit={
                          result.words.length > 0 && (groups[index]?.length ?? 0) === 0
                            ? undefined
                            : onEdit
                        }
                      />
                    ),
                  )}
            </ol>
          )}
          {view === "plain" && <p className="transcript-text">{text}</p>}
        </section>
      )}
    </div>
  );
}
