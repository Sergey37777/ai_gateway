import { useEffect, useReducer, useRef, useState } from "react";
import { userMessage, isAbortError } from "../api/errors";
import { createTranscription as defaultCreate } from "../api/transcriptions";
import type { TranscriptionJob } from "../api/types";
import { ErrorBanner } from "../components/ErrorBanner";
import { projectById, useProjects } from "../projects/context";
import { combineHint } from "../projects/hint";
import { ProjectSelect } from "../projects/ProjectSelect";
import type { ScreenProps } from "../screen";
import { extractAudio as defaultExtractAudio } from "./extractAudio";
import { FilePicker } from "./FilePicker";
import { MicRecorder } from "./MicRecorder";
import { extractedTooLarge, planUpload } from "./plan";
import { Progress } from "./Progress";
import { SpeakerCount } from "./SpeakerCount";
import {
  readDiarizationChoice,
  storeDiarizationChoice,
  type DiarizationChoice,
} from "./storedDiarization";
import { MAX_HINT, readHint, storeHint } from "./storedHint";
import { initialTranscribeState, isBusy, progressValue, transcribeReducer } from "./state";

interface Deps {
  createTranscription?: typeof defaultCreate;
  extractAudio?: typeof defaultExtractAudio;
}

interface Props extends ScreenProps {
  /** Сервер принял файл: задача создана; `file` — исходный (для плеера с видеорядом). */
  onCreated: (job: TranscriptionJob, file: File) => void;
  /** Подмена API в тестах. */
  deps?: Deps;
}

/** Приём файлов: модель, язык, зона загрузки, микрофон; распознаёт фоновая очередь. */
export function TranscribeScreen({ config, onDirtyChange, onCreated, deps }: Props) {
  const createTranscription = deps?.createTranscription ?? defaultCreate;
  const extractAudio = deps?.extractAudio ?? defaultExtractAudio;
  const models = config.models.filter((m) => m.kind === "transcription");
  const [model, setModel] = useState(config.default_transcription);
  const [language, setLanguage] = useState("");
  const diarizationAvailable = config.default_diarization !== null;
  const [diarize, setDiarize] = useState<DiarizationChoice>(readDiarizationChoice);
  const changeDiarize = (next: DiarizationChoice) => {
    setDiarize(next);
    storeDiarizationChoice(next);
  };
  const [hint, setHint] = useState(readHint);
  const { projects, targets, setTarget, move } = useProjects();
  const project = projectById(projects, targets.transcription);
  const combined = combineHint(hint, project?.hint ?? "");
  const [rejection, setRejection] = useState<string | null>(null);
  const [state, dispatch] = useReducer(transcribeReducer, initialTranscribeState);
  const nextOpId = useRef(1);
  const controllerRef = useRef<AbortController | null>(null);
  const busy = isBusy(state.phase);

  // после создания задачи работа на сервере — уйти со страницы можно
  useEffect(() => {
    onDirtyChange(busy);
  }, [busy, onDirtyChange]);

  useEffect(
    () => () => {
      controllerRef.current?.abort();
    },
    [],
  );

  const run = async (file: File) => {
    // запись с микрофона может закончиться, пока идёт операция с другим файлом
    if (controllerRef.current !== null) {
      setRejection("Дождитесь окончания текущей загрузки или отмените её");
      return;
    }
    const plan = planUpload(file, config.max_upload_mb);
    if (plan.kind === "too_large") {
      setRejection(plan.message);
      return;
    }
    setRejection(null);
    const opId = nextOpId.current++;
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    dispatch({ type: "start", opId, source: file, extract: plan.kind === "extract" });
    try {
      let upload = file;
      if (plan.kind === "extract") {
        upload = await extractAudio(file, {
          signal,
          onProgress: (progress) => {
            dispatch({ type: "extractProgress", opId, progress });
          },
        });
        const tooLarge = extractedTooLarge(upload.size, config.max_upload_mb);
        if (tooLarge !== null) throw new Error(tooLarge);
        dispatch({ type: "extracted", opId });
      }
      const job = await createTranscription(
        upload,
        {
          model,
          language: language === "" ? null : language,
          // на сервер уходит извлечённая дорожка (.mka) — название берём у исходного видео
          title: plan.kind === "extract" ? file.name : null,
          ...(combined.text !== "" && { hotwords: combined.text }),
          ...(diarizationAvailable &&
            diarize.enabled && { diarize: true, numSpeakers: diarize.count }),
        },
        {
          signal,
          onUploadProgress: (progress) => {
            dispatch({ type: "uploadProgress", opId, progress });
          },
        },
      );
      dispatch({ type: "created", opId });
      // не вышло — запись остаётся без проекта, об этом скажет её страница
      if (project !== null) await move([{ kind: "transcription", id: job.id }], project.id);
      onCreated(job, file);
    } catch (error) {
      if (isAbortError(error)) return;
      dispatch({ type: "fail", opId, message: userMessage(error) });
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  };

  const onFile = (file: File) => {
    void run(file);
  };

  const cancel = () => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    dispatch({ type: "cancel" });
  };

  return (
    <div className="stack transcribe">
      <FilePicker
        disabled={busy}
        onFile={onFile}
        progress={progressValue(state.phase)}
        status={busy ? <Progress phase={state.phase} onCancel={cancel} /> : undefined}
        footnote={
          <>
            Файлы до {config.max_upload_mb} МБ. Из видео больше лимита браузер сам извлечёт
            аудиодорожку и отправит только её.
          </>
        }
      >
        <MicRecorder disabled={busy} onRecorded={onFile} />
      </FilePicker>
      <div className="toolbar">
        <div className="row">
          <div className="field">
            <label htmlFor="transcribe-model">Модель</label>
            <select
              id="transcribe-model"
              value={model}
              disabled={busy}
              onChange={(event) => {
                setModel(event.target.value);
              }}
            >
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="transcribe-language">Язык</label>
            <select
              id="transcribe-language"
              value={language}
              disabled={busy}
              onChange={(event) => {
                setLanguage(event.target.value);
              }}
            >
              <option value="">Автоопределение</option>
              {config.languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.code} — {l.name}
                </option>
              ))}
            </select>
          </div>
          {diarizationAvailable && (
            <div className="field field-diarize">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={diarize.enabled}
                  disabled={busy}
                  onChange={(event) => {
                    changeDiarize({ ...diarize, enabled: event.target.checked });
                  }}
                />
                Разметить спикеров
              </label>
              {diarize.enabled && (
                <div className="row diarize-count">
                  <label htmlFor="transcribe-speakers">Спикеров</label>
                  <SpeakerCount
                    id="transcribe-speakers"
                    value={diarize.count}
                    disabled={busy}
                    onChange={(count) => {
                      changeDiarize({ ...diarize, count });
                    }}
                  />
                </div>
              )}
            </div>
          )}
          <ProjectSelect
            id="transcribe-project"
            value={targets.transcription}
            disabled={busy}
            onChange={(id) => {
              setTarget("transcription", id);
            }}
          />
          <div className="field field-hint">
            <label htmlFor="transcribe-hint">Подсказка</label>
            <input
              id="transcribe-hint"
              type="text"
              placeholder="Имена, названия, термины через запятую"
              maxLength={MAX_HINT}
              value={hint}
              disabled={busy}
              onChange={(event) => {
                setHint(event.target.value);
                storeHint(event.target.value);
              }}
            />
          </div>
        </div>
        {combined.added.length > 0 && (
          <p className="muted small transcribe-terms">
            Из проекта добавится: {combined.added.join(", ")}
            {combined.dropped > 0 && `. Не поместилось: ${String(combined.dropped)}`}
          </p>
        )}
      </div>
      {rejection !== null && <ErrorBanner message={rejection} />}
      {state.phase.name === "error" && <ErrorBanner message={state.phase.message} />}
    </div>
  );
}
