import { useCallback, useEffect, useRef, useState } from "react";
import { ActionBoard } from "../actions/ActionBoard";
import { ApiError, userMessage } from "../api/errors";
import * as api from "../api/transcriptions";
import type {
  EditTarget,
  SpeakerData,
  Transcription,
  TranscriptionJob,
  UiModel,
} from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { AgentAccess } from "../connect/AgentAccess";
import { projectOf, useProjects } from "../projects/context";
import { ProjectField } from "../projects/ProjectField";
import { PageBar } from "../components/PageBar";
import { Parts, type Part } from "../components/Parts";
import { Waveform } from "../components/Waveform";
import { RecordQuestions } from "../record/RecordQuestions";
import type { RecordDeps } from "../record/RecordThread";
import { Downloads } from "../transcribe/Downloads";
import { formatClock } from "../transcribe/exports";
import { baseName, isVideo } from "../transcribe/media";
import { TranscriptView } from "../transcribe/TranscriptView";
import { DiarizationMenu, DiarizationStatus } from "./Diarization";
import { formatDate, statusLabel } from "./format";
import { LiveTranscript } from "./LiveTranscript";
import { isActive, usePolling } from "./poll";

type Api = Pick<
  typeof api,
  | "getTranscription"
  | "getResult"
  | "getPartial"
  | "getAudio"
  | "cancelTranscription"
  | "retryTranscription"
  | "renameTranscription"
  | "deleteTranscription"
  | "requestDiarization"
  | "renameSpeakers"
  | "clearSpeakers"
  | "editResult"
  | "resetResult"
>;

interface Props {
  id: string;
  /** `?t=…` — открыть на этой секунде (переход из поиска). */
  startAt?: number | null;
  /** Только что загруженный файл (с видеорядом) — играть его, а не Opus с сервера. */
  localFile: File | null;
  onDeleted: () => void;
  /** В шлюзе настроена разметка спикеров (`default_diarization`). */
  diarization?: boolean;
  /** Чат-модели шлюза: пусто — вопросы к записи не предлагаются (этап 9). */
  chatModels?: UiModel[];
  /** Подмена API в тестах. */
  deps?: Partial<Api>;
  questionDeps?: Partial<RecordDeps>;
}

const POLL_INTERVAL = 1000;
const NO_MODELS: UiModel[] = [];

type Loaded = { result: Transcription; media: Blob | null };

type PartId = "text" | "questions" | "tasks";

/** Разметка ждёт или идёт — запись надо опрашивать, хотя распознавание готово. */
function diarizing(job: TranscriptionJob): boolean {
  const status = job.diarization?.status;
  return job.status === "done" && (status === "queued" || status === "running");
}

/** Запись истории: ход задачи с отменой, ошибка с повтором, готовая расшифровка и вопросы к ней. */
export function RecordScreen({
  id,
  startAt = null,
  localFile,
  onDeleted,
  diarization = false,
  chatModels = NO_MODELS,
  deps,
  questionDeps,
}: Props) {
  const [client] = useState<Api>(() => ({ ...api, ...deps }));
  const [job, setJob] = useState<TranscriptionJob | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [part, setPart] = useState<PartId>("text");
  const [editing, setEditing] = useState(false);
  const [now] = useState(() => new Date());
  const seekRef = useRef<((time: number) => void) | null>(null);
  const seekTo = useCallback((time: number) => {
    setPart("text");
    seekRef.current?.(time);
  }, []);
  const { getTranscription, getResult, getAudio } = client;
  const project = projectOf(useProjects().projects, "transcription", id);

  const fetchJob = useCallback(
    () =>
      getTranscription(id).then(
        (fresh) => {
          setJob(fresh);
          setError(null);
        },
        (e: unknown) => {
          if (e instanceof ApiError && e.status === 404) setMissing(true);
          else setError(userMessage(e));
        },
      ),
    [getTranscription, id],
  );

  useEffect(() => {
    void fetchJob();
  }, [fetchJob]);

  usePolling(fetchJob, POLL_INTERVAL, job !== null && (isActive(job.status) || diarizing(job)));

  // разметка закончилась (или её убрали) — перечитать результат, аудио оставить
  const speakersKey = `${job?.diarization?.status ?? "none"}:${String(job?.diarization?.speakers)}`;
  const shownKey = useRef<string | null>(null);
  useEffect(() => {
    if (loaded === null || job === null) return undefined;
    // результат показан — запомнить, при какой разметке: и если она ещё идёт, иначе её конец
    // остался бы незамеченным
    shownKey.current ??= speakersKey;
    if (diarizing(job) || shownKey.current === speakersKey) return undefined;
    shownKey.current = speakersKey;
    const stale = new AbortController();
    getResult(id).then(
      (result) => {
        if (!stale.signal.aborted)
          setLoaded((prev) => (prev === null ? prev : { ...prev, result }));
      },
      (e: unknown) => {
        if (!stale.signal.aborted) setError(userMessage(e));
      },
    );
    return () => {
      stale.abort();
    };
  }, [getResult, id, job, loaded, speakersKey]);

  const done = job?.status === "done";
  const hasAudio = job?.has_audio ?? false;
  useEffect(() => {
    if (!done || loaded !== null) return undefined;
    const stale = new AbortController();
    Promise.all([getResult(id), localFile ?? (hasAudio ? getAudio(id) : null)]).then(
      ([result, media]) => {
        if (!stale.signal.aborted) setLoaded({ result, media });
      },
      (e: unknown) => {
        if (!stale.signal.aborted) setError(userMessage(e));
      },
    );
    return () => {
      stale.abort();
    };
  }, [done, getAudio, getResult, hasAudio, id, localFile, loaded]);

  const act = (action: () => Promise<TranscriptionJob>) => {
    action().then(setJob, (e: unknown) => {
      setError(userMessage(e));
    });
  };

  if (missing) {
    return (
      <div className="record-missing">
        <p>Такой записи нет — возможно, её удалили</p>
        <a href="#history">Вся история</a>
      </div>
    );
  }
  if (job === null) {
    return error === null ? (
      <p className="muted">Загрузка…</p>
    ) : (
      <ErrorBanner message={error} onRetry={() => void fetchJob()} />
    );
  }

  const remove = () => {
    const question =
      `Удалить запись «${job.title}»? Текст и аудио пропадут. ` +
      "Цитаты из неё в сохранённых ответах поиска останутся" +
      (project === null ? "." : `, принятые задачи — в проекте «${project.name}».`);
    if (!window.confirm(question)) return;
    client.deleteTranscription(id).then(onDeleted, (e: unknown) => {
      setError(userMessage(e));
    });
  };

  const setSpeakers = (speakers: SpeakerData) => {
    setLoaded((prev) => (prev === null ? prev : { ...prev, result: { ...prev.result, speakers } }));
  };

  const setResult = (result: Transcription) => {
    setLoaded((prev) => (prev === null ? prev : { ...prev, result }));
  };

  const editLine = async (target: EditTarget, text: string, revision: number) => {
    const result = await client.editResult(id, target, text, revision);
    setResult(result);
    return result;
  };

  const reload = () => {
    client.getResult(id).then(setResult, (e: unknown) => {
      setError(userMessage(e));
    });
  };

  const resetText = () => {
    if (loaded === null) return;
    if (!window.confirm("Вернуть распознанный текст? Все исправления пропадут.")) return;
    client.resetResult(id, loaded.result.revision).then(setResult, (e: unknown) => {
      setError(userMessage(e));
      // правили в другой вкладке — показать, что там сейчас
      if (e instanceof ApiError && e.code === "transcription_conflict") reload();
    });
  };

  const startDiarization = (count: number | null) => {
    act(() => client.requestDiarization(id, count));
  };
  const clearSpeakers = () => {
    if (!window.confirm("Убрать разметку спикеров? Имена спикеров тоже пропадут.")) return;
    client.clearSpeakers(id).then(
      () => void fetchJob(),
      (e: unknown) => {
        setError(userMessage(e));
      },
    );
  };

  const result = loaded?.result ?? null;
  const menu = (close: () => void) => (
    <>
      <ProjectField kind="transcription" id={id} />
      {done && <AgentAccess kind="transcription" id={id} />}
      {result !== null && <Downloads result={result} name={baseName(job.title)} onDone={close} />}
      {diarization && done && job.has_audio && (
        <DiarizationMenu
          diarization={job.diarization}
          hasSpeakers={(result?.speakers ?? null) !== null}
          onStart={(count) => {
            close();
            startDiarization(count);
          }}
          onClear={() => {
            close();
            clearSpeakers();
          }}
        />
      )}
      {result?.edited === true && (
        <button
          type="button"
          className="menu-item"
          disabled={editing}
          onClick={() => {
            close();
            resetText();
          }}
        >
          Вернуть исходный текст
        </button>
      )}
      <p className="menu-note">
        Распознала {job.model}
        {result !== null && result.language !== "" && `, язык: ${result.language}`}
      </p>
    </>
  );

  const parts = ({ result: shown, media }: Loaded): Part<PartId>[] => {
    const onSeek = media === null ? null : seekTo;
    const text: Part<PartId> = {
      id: "text",
      label: "Текст",
      column: "main",
      content: (
        <TranscriptView
          result={shown}
          startAt={startAt}
          media={media}
          video={localFile !== null && isVideo(localFile)}
          seekRef={seekRef}
          onEditLine={editLine}
          onEditing={setEditing}
          onReload={reload}
          onRenameSpeaker={(label, name) => {
            client.renameSpeakers(id, { [label]: name }).then(setSpeakers, (e: unknown) => {
              setError(userMessage(e));
            });
          }}
        />
      ),
    };
    if (chatModels.length === 0 || shown.text.trim() === "") return [text];
    return [
      text,
      {
        id: "questions",
        label: "Вопросы",
        column: "side",
        content: (
          <RecordQuestions
            record={{ id, title: job.title }}
            result={shown}
            models={chatModels}
            onSeek={onSeek}
            {...(questionDeps !== undefined && { deps: questionDeps })}
          />
        ),
      },
      {
        id: "tasks",
        label: "Задачи",
        column: "side",
        content: (
          <ActionBoard
            scope={{ kind: "transcription", id }}
            models={chatModels}
            preferred={project?.model ?? null}
            hint={project?.hint ?? ""}
            contents={JSON.stringify(shown.speakers?.names ?? {})}
            onSeek={onSeek}
          />
        ),
      },
    ];
  };

  return (
    <div className="record">
      <PageBar
        back={{ href: "#history", label: "Вся история" }}
        title={job.title}
        meta={
          <>
            <span>{formatDate(job.created_at, now)}</span>
            {result !== null && <span className="tabular">{formatClock(result.duration)}</span>}
            {result === null && <span>{job.model}</span>}
          </>
        }
        {...(!isActive(job.status) && {
          onRename: (title: string) => {
            act(() => client.renameTranscription(id, title));
          },
          menu: {
            label: "Действия с записью",
            renderItems: menu,
            remove: { label: "Удалить", onClick: remove },
          },
        })}
      />
      {error !== null && <ErrorBanner message={error} />}
      {diarization && done && job.has_audio && (
        <DiarizationStatus
          diarization={job.diarization}
          onStart={startDiarization}
          onCancel={() => {
            act(() => client.cancelTranscription(id));
          }}
        />
      )}
      {done && loaded !== null ? (
        <Parts label="Части записи" parts={parts(loaded)} selected={part} onSelect={setPart} />
      ) : (
        <section className="record-pending sheet">
          {isActive(job.status) && (
            <>
              <Waveform progress={job.status === "running" ? job.progress : null} />
              <div className="progress">
                <p className="progress-label" aria-live="polite">
                  {statusLabel(job)}
                </p>
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => {
                    act(() => client.cancelTranscription(id));
                  }}
                >
                  Отмена
                </button>
              </div>
              <p className="muted small">
                Вкладку можно закрыть — распознавание идёт на сервере и сохранится в истории.
              </p>
            </>
          )}
          {job.status === "failed" && job.error !== null && (
            <ErrorBanner
              message={job.error.message}
              {...(job.retryable && {
                onRetry: () => {
                  act(() => client.retryTranscription(id));
                },
              })}
            />
          )}
          {job.status === "cancelled" && (
            <div className="row">
              <p className="muted">Распознавание отменено</p>
              {job.retryable && (
                <button
                  type="button"
                  onClick={() => {
                    act(() => client.retryTranscription(id));
                  }}
                >
                  Повторить
                </button>
              )}
            </div>
          )}
          {(job.status === "running" || done) && (
            <LiveTranscript
              key={job.started_at}
              id={id}
              running={job.status === "running"}
              getPartial={client.getPartial}
            />
          )}
          {done && loaded === null && error === null && <p className="muted">Загрузка…</p>}
        </section>
      )}
    </div>
  );
}
