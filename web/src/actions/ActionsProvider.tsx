import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as actionsApi from "../api/actions";
import { streamChat } from "../api/chat";
import { isAbortError, userMessage } from "../api/errors";
import { getResult } from "../api/transcriptions";
import { transcriptLines } from "../record/context";
import { speakerLabels, speakerName } from "../transcribe/speakers";
import { withoutKnown } from "./board";
import {
  ActionsContext,
  type ActionsDeps,
  type ActionsValue,
  type ScanJob,
  type ScanOutcome,
  type ScanRun,
} from "./context";
import { extractActions, ExtractError } from "./extract";

interface Props {
  children: ReactNode;
  /** Подмена API в тестах. */
  deps?: Partial<ActionsDeps>;
}

/** Ищет задачи в записях по одной; найденное по каждой сохраняется сразу. */
export function ActionsProvider({ children, deps }: Props) {
  const [api] = useState<ActionsDeps>(() => ({ ...actionsApi, streamChat, getResult, ...deps }));
  const [run, setRun] = useState<ScanRun | null>(null);
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [version, setVersion] = useState(0);
  const active = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      active.current?.abort();
    },
    [],
  );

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
      const fresh = withoutKnown(found, items);
      await api.saveScan(record.id, fresh);
      return fresh.length;
    },
    [api],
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
            problems.push(
              `«${title}»: ${error instanceof ExtractError ? error.message : userMessage(error)}`,
            );
            // негодный ответ — беда одной записи, всё прочее повторилось бы и на остальных
            if (!(error instanceof ExtractError)) break;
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
    () => ({ api, run, outcome, version, start, stop }),
    [api, run, outcome, version, start, stop],
  );
  return <ActionsContext.Provider value={value}>{children}</ActionsContext.Provider>;
}
