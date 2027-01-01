import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as actionsApi from "../api/actions";
import { streamChat } from "../api/chat";
import { embed } from "../api/embeddings";
import { ApiError, isAbortError, userMessage } from "../api/errors";
import { getResult } from "../api/transcriptions";
import { ModelList } from "../chat/effort";
import { transcriptLines } from "../record/context";
import { speakerLabels, speakerName } from "../transcribe/speakers";
import { unclearFound, withoutKnown } from "./board";
import {
  ActionsContext,
  type ActionsDeps,
  type ActionsValue,
  type ScanJob,
  type ScanOutcome,
  type ScanRun,
} from "./context";
import { extractActions, ExtractError } from "./extract";
import { createCompare } from "./meaning";

interface Props {
  children: ReactNode;
  /** Подмена API в тестах. */
  deps?: Partial<ActionsDeps>;
}

/** Беда одной записи: остальные она не касается. `null` — на них повторилось бы то же самое. */
function ownProblem(error: unknown): string | null {
  if (error instanceof ExtractError) return error.message;
  const gone = error instanceof ApiError && error.code === "transcription_not_found";
  return gone ? "запись удалена" : null;
}

/** Ищет задачи в записях по одной; найденное по каждой сохраняется сразу. */
export function ActionsProvider({ children, deps }: Props) {
  const [api] = useState<ActionsDeps>(() => ({
    ...actionsApi,
    streamChat,
    embed,
    getResult,
    ...deps,
  }));
  const [run, setRun] = useState<ScanRun | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [version, setVersion] = useState(0);
  const active = useRef<AbortController | null>(null);
  const vectors = useContext(ModelList).find((model) => model.kind === "embedding")?.id;
  const compare = useMemo(
    () => createCompare(vectors === undefined ? null : (texts) => api.embed(vectors, texts)),
    [api, vectors],
  );

  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );

  const busy = run !== null;
  useEffect(() => {
    if (!busy) return undefined;
    // ищет браузер: с закрытой страницей поиск прервётся
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [busy]);

  const scan = useCallback(
    async (
      record: ScanJob["records"][number],
      { model, hint }: ScanJob,
      signal: AbortSignal,
      onPart: (part: number, parts: number) => void,
    ): Promise<number> => {
      const result = await api.getResult(record.id);
      const { speakers } = result;
      const names =
        speakers === null
          ? []
          : speakerLabels(speakers).map((label) => speakerName(label, speakers.names));
      const found = await extractActions({
        record: { duration: result.duration, names },
        lines: transcriptLines(result),
        hint,
        model,
        stream: api.streamChat,
        signal,
        onPart,
      });
      const { items } = await api.getBoard({ kind: "transcription", id: record.id });
      signal.throwIfAborted();
      const fresh = withoutKnown(found, items, await compare(unclearFound(found, items)));
      signal.throwIfAborted();
      await api.saveScan(record.id, fresh);
      return fresh.length;
    },
    [api, compare],
  );

  const start = useCallback(
    (job: ScanJob) => {
      if (active.current !== null) return;
      const controller = new AbortController();
      active.current = controller;
      const { signal } = controller;
      const ids = job.records.map((record) => record.id);
      setOutcome(null);

      const work = async () => {
        let found = 0;
        const problems: string[] = [];
        for (const [index, record] of job.records.entries()) {
          const { title } = record;
          const show = (part: number, parts: number) => {
            setRun({ ids, number: index + 1, title, part, parts });
          };
          show(1, 1);
          try {
            // oxlint-disable-next-line no-await-in-loop -- модель одна: записи идут по очереди
            found += await scan(record, job, signal, show);
            setVersion((value) => value + 1);
          } catch (error) {
            if (signal.aborted || isAbortError(error)) return;
            const own = ownProblem(error);
            problems.push(`«${title}»: ${own ?? userMessage(error)}`);
            if (own === null) break;
          }
        }
        setOutcome({ ids, found, problems });
      };
      void work().finally(() => {
        if (active.current === controller) active.current = null;
        setRun(null);
      });
    },
    [scan],
  );

  const stop = useCallback(() => {
    active.current?.abort();
  }, []);

  const value = useMemo<ActionsValue>(
    () => ({ api, run, outcome, version, compare, start, stop }),
    [api, run, outcome, version, compare, start, stop],
  );
  return <ActionsContext.Provider value={value}>{children}</ActionsContext.Provider>;
}
