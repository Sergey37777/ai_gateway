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
import { TitleEditor } from "../components/TitleEditor";
import { Waveform } from "../components/Waveform";
import { RecordQuestions } from "../record/RecordQuestions";
import type { RecordDeps } from "../record/RecordThread";
import { baseName, isVideo } from "../transcribe/media";
import { TranscriptView } from "../transcribe/TranscriptView";
import { DiarizationPanel } from "./DiarizationPanel";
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

/** Запись истории: ход задачи с отменой, ошибка с повтором, готовый результат с действиями. */
/** Разметка ждёт или идёт — запись надо опрашивать, хотя распознавание готово. */
function diarizing(job: TranscriptionJob): boolean {
  const status = job.diarization?.status;
  return job.status === "done" && (status === "queued" || status === "running");
}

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
  const client: Api = { ...api, ...deps };
  const [job, setJob] = useState<TranscriptionJob | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [now] = useState(() => new Date());
  const seekRef = useRef<((time: number) => void) | null>(null);
  const seekTo = useCallback((time: number) => {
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

  const title = renaming ? (
    <TitleEditor
      title={job.title}
      onSave={(value) => {
        setRenaming(false);
        act(() => client.renameTranscription(id, value));
      }}
      onCancel={() => {
        setRenaming(false);
      }}
    />
  ) : (
    <h2 className="record-title">{job.title}</h2>
  );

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

  const diarizationPanel = diarization && done && job.has_audio && (
    <DiarizationPanel
      diarization={job.diarization}
      hasSpeakers={(loaded?.result.speakers ?? null) !== null}
      onStart={(count) => {
        act(() => client.requestDiarization(id, count));
      }}
      onCancel={() => {
        act(() => client.cancelTranscription(id));
      }}
      onClear={() => {
        if (!window.confirm("Убрать разметку спикеров? Имена спикеров тоже пропадут.")) return;
        client.clearSpeakers(id).then(
          () => void fetchJob(),
          (e: unknown) => {
            setError(userMessage(e));
          },
        );
      }}
    />
  );

  const actions = (
    <div className="record-actions">
      <ProjectField kind="transcription" id={id} />
      {done && <AgentAccess kind="transcription" id={id} />}
      <button
        type="button"
        className="button-secondary"
        onClick={() => {
          setRenaming(true);
        }}
      >
        Переименовать
      </button>
      <button type="button" className="button-secondary button-quiet-danger" onClick={remove}>
        Удалить
      </button>
    </div>
  );

  return (
    <div className="record stack">
      <a className="record-back" href="#history">
        Вся история
      </a>
      {error !== null && <ErrorBanner message={error} />}
      {done && loaded !== null ? (
        <TranscriptView
          result={loaded.result}
          startAt={startAt}
          title={renaming ? "" : job.title}
          titleSlot={renaming ? title : undefined}
          media={loaded.media}
          video={localFile !== null && isVideo(localFile)}
          downloadName={baseName(job.title)}
          actions={
            <>
              {diarizationPanel}
              {actions}
            </>
          }
          seekRef={seekRef}
          above={
            chatModels.length > 0 &&
            loaded.result.text.trim() !== "" && (
              <>
                <RecordQuestions
                  record={{ id, title: job.title }}
                  result={loaded.result}
                  models={chatModels}
                  onSeek={loaded.media === null ? null : seekTo}
                  {...(questionDeps !== undefined && { deps: questionDeps })}
                />
                <ActionBoard
                  scope={{ kind: "transcription", id }}
                  models={chatModels}
                  preferred={project?.model ?? null}
                  hint={project?.hint ?? ""}
                  contents={JSON.stringify(loaded.result.speakers?.names ?? {})}
                  onSeek={loaded.media === null ? null : seekTo}
                />
              </>
            )
          }
          onEditLine={editLine}
          onReset={resetText}
          onReload={reload}
          onRenameSpeaker={(label, name) => {
            client.renameSpeakers(id, { [label]: name }).then(setSpeakers, (e: unknown) => {
              setError(userMessage(e));
            });
          }}
        />
      ) : (
        <section className="record-pending sheet">
          {title}
          <p className="record-meta muted small">
            <span>{formatDate(job.created_at, now)}</span>
            <span>{job.model}</span>
          </p>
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
          {!isActive(job.status) && actions}
        </section>
      )}
    </div>
  );
}
