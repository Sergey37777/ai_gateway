import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { Transcription } from "../api/types";
import { CopyButton } from "../components/CopyButton";
import { LineEditor } from "./LineEditor";
import { targetKey, wordOffsets } from "./lines";
import { EXPORT_FORMATS, EXPORTERS, formatClock, speakerText, type ExportFormat } from "./exports";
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
  title: string;
  /** Вместо заголовка (например, поле переименования). */
  titleSlot?: ReactNode;
  /** Что играть: исходный файл (свежая загрузка) или Opus из истории; `null` — аудио нет. */
  media: Blob | null;
  video: boolean;
  /** Имя скачиваемых файлов без расширения. */
  downloadName: string;
  /** Действия записи под скачиванием (переименование, удаление, разметка спикеров). */
  actions?: ReactNode;
  /** Переименование спикера; без него имена в легенде не редактируются. */
  onRenameSpeaker?: (label: string, name: string) => void;
  /** Сохранение исправленной строки; без него текст только для чтения. */
  onEditLine?: SaveLine;
  /** Возврат к распознанному тексту. */
  onReset?: () => void;
  /** Перечитать запись после конфликта правок. */
  onReload?: () => void;
  /** Блок над текстом: вопросы к записи. */
  above?: ReactNode;
  /** Сюда кладётся перемотка плеера — для таймкодов в ответах модели. */
  seekRef?: RefObject<((time: number) => void) | null>;
}

type View = "utterances" | "segments";

const MIME: Record<ExportFormat, string> = {
  txt: "text/plain;charset=utf-8",
  srt: "application/x-subrip;charset=utf-8",
  vtt: "text/vtt;charset=utf-8",
  json: "application/json",
};

function download(content: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Результат: плеер, текст, сегменты с перемоткой, скачивание. */
export function TranscriptView({
  result,
  startAt = null,
  title,
  titleSlot,
  media,
  video,
  downloadName,
  actions,
  onRenameSpeaker,
  onEditLine,
  onReset,
  onReload,
  above,
  seekRef,
}: Props) {
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [playerFailed, setPlayerFailed] = useState(false);
  const seekable = media !== null && !playerFailed;
  const groups = useMemo(() => groupWords(result.segments, result.words), [result]);
  const utterances = useMemo(() => buildUtterances(result), [result]);
  const diarized = result.speakers !== null && utterances.length > 0;
  const [view, setView] = useState<View>("utterances");
  const showUtterances = diarized && view === "utterances";
  const [active, setActive] = useState<{ segment: number; word: number | null } | null>(() => {
    if (startAt === null) return null;
    // место может прийтись на паузу — тогда следующая строка
    const segment = (diarized ? utterances : result.segments).findIndex((r) => r.end > startAt);
    return segment < 0 ? null : { segment, word: null };
  });
  const names = result.speakers?.names ?? {};
  const offsets = useMemo(() => wordOffsets(groups), [groups]);
  const editor = useLineEditor(result, onEditLine);
  const { edit, closedKey } = editor;
  const editKey = edit === null ? null : targetKey(edit.target);
  const onEdit = onEditLine === undefined ? undefined : editor.open;
  const listRef = useRef<HTMLOListElement>(null);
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
    if (startAt === null) return;
    const row = listRef.current?.querySelector(".segment-active");
    // в jsdom scrollIntoView нет
    if (typeof row?.scrollIntoView === "function") row.scrollIntoView({ block: "center" });
  }, [startAt]);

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
    seekRef.current = seek;
    return () => {
      seekRef.current = null;
    };
  }, [seekRef, seek]);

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
  const rowKeys = showUtterances
    ? utterances.map((u) => targetKey({ words: [u.from, u.from + u.words.length] }))
    : result.segments.map((segment, index) => {
        const from = offsets[index] ?? 0;
        const count = groups[index]?.length ?? 0;
        return targetKey(count === 0 ? { segment: segment.id } : { words: [from, from + count] });
      });

  return (
    <div className="result">
      <aside className="result-side">
        <div className="result-head">
          {titleSlot ?? <h2 className="result-title">{title}</h2>}
          <dl className="result-meta">
            {result.language !== "" && (
              <div>
                <dt>Язык</dt>
                <dd>{result.language}</dd>
              </div>
            )}
            <div>
              <dt>Длительность</dt>
              <dd className="tabular">{formatClock(result.duration)}</dd>
            </div>
          </dl>
        </div>
        {media !== null &&
          !playerFailed &&
          (video ? (
            <video className="player player-video" {...mediaProps} />
          ) : (
            <audio className="player" {...mediaProps} />
          ))}
        {media === null && <p className="muted small">Аудио для этой записи не сохранилось</p>}
        {playerFailed && <p className="muted">Браузер не может воспроизвести этот файл</p>}
        <div className="downloads">
          <span className="muted small">Скачать</span>
          <div className="downloads-list">
            {EXPORT_FORMATS.map((format) => (
              <button
                key={format}
                type="button"
                className="button-chip"
                onClick={() => {
                  download(EXPORTERS[format](result), `${downloadName}.${format}`, MIME[format]);
                }}
              >
                {format}
              </button>
            ))}
          </div>
        </div>
        {result.speakers !== null && diarized && (
          <SpeakerLegend
            speakers={result.speakers}
            {...(onRenameSpeaker !== undefined && { onRename: onRenameSpeaker })}
          />
        )}
        {result.edited && (
          <div className="edited-note">
            <span className="muted small">Текст исправлен</span>
            {onReset !== undefined && (
              <button
                type="button"
                className="button-secondary"
                disabled={edit !== null}
                onClick={onReset}
              >
                Вернуть исходный текст
              </button>
            )}
          </div>
        )}
        {actions}
      </aside>

      {empty ? (
        <p className="sheet muted result-main">Речь не распознана</p>
      ) : (
        <div className="result-main">
          {above}
          <section className="sheet">
            <div className="sheet-head">
              <h3>Текст</h3>
              <CopyButton text={text} />
            </div>
            <p className="transcript-text">{text}</p>
          </section>
          <section className="sheet">
            <div className="sheet-head">
              {diarized ? (
                <div className="view-switch" role="group" aria-label="Вид">
                  {(["utterances", "segments"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      className="button-chip"
                      aria-pressed={view === option}
                      onClick={() => {
                        setView(option);
                        setActive(null);
                      }}
                    >
                      {option === "utterances" ? "Реплики" : "Сегменты"}
                    </button>
                  ))}
                </div>
              ) : (
                <h3>Сегменты</h3>
              )}
              {seekable && (
                <span className="muted small">Нажмите на слово или таймкод, чтобы перемотать</span>
              )}
            </div>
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
                : result.segments.map((segment, index) =>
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
          </section>
        </div>
      )}
    </div>
  );
}
