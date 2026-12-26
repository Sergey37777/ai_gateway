import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, userMessage } from "../api/errors";
import type { EditTarget, Transcription } from "../api/types";
import { resizeTarget, shiftTarget, targetKey, type EditableLine } from "./lines";

export type SaveLine = (
  target: EditTarget,
  text: string,
  revision: number,
) => Promise<Transcription>;

export interface LineEdit extends EditableLine {
  draft: string;
  /** Версия, которую видел пользователь: чужую правку сервер отклонит (409). */
  revision: number;
  saving: boolean;
  error: string | null;
  conflict: boolean;
}

export interface LineEditorState {
  edit: LineEdit | null;
  /** Открыть строку; изменённая до этого сначала сохраняется. */
  open: (line: EditableLine) => void;
  change: (draft: string) => void;
  save: () => void;
  close: () => void;
  /** Ключ закрытой строки: на её кнопку возвращается фокус. */
  closedKey: string | null;
}

function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

export function isChanged(edit: LineEdit): boolean {
  return normalize(edit.draft) !== normalize(edit.text);
}

/** Правка одной строки расшифровки: черновик, сохранение, ошибка, переход к другой строке. */
export function useLineEditor(result: Transcription, onSave?: SaveLine): LineEditorState {
  const [edit, setEdit] = useState<LineEdit | null>(null);
  const [closedKey, setClosedKey] = useState<string | null>(null);
  // зеркала: второй Enter в том же тике не должен отправить правку повторно, а колбэки строк
  // должны быть стабильными (строки мемоизированы)
  const editRef = useRef<LineEdit | null>(null);
  const resultRef = useRef(result);
  const saveRef = useRef(onSave);
  useEffect(() => {
    resultRef.current = result;
    saveRef.current = onSave;
  }, [result, onSave]);

  const put = useCallback((next: LineEdit | null) => {
    if (next === null && editRef.current !== null) setClosedKey(targetKey(editRef.current.target));
    editRef.current = next;
    setEdit(next);
  }, []);

  const start = useCallback(
    (line: EditableLine, revision: number) => {
      put({ ...line, draft: line.text, revision, saving: false, error: null, conflict: false });
    },
    [put],
  );

  const submit = useCallback(
    (then?: EditableLine) => {
      const current = editRef.current;
      const saveLine = saveRef.current;
      if (current === null || current.saving || saveLine === undefined) return;
      if (!isChanged(current)) {
        put(null);
        if (then !== undefined) start(then, resultRef.current.revision);
        return;
      }
      const before = resultRef.current.words.length;
      put({ ...current, saving: true, error: null });
      saveLine(current.target, normalize(current.draft), current.revision).then(
        (saved) => {
          const delta = saved.words.length - before;
          put(null);
          setClosedKey(targetKey(resizeTarget(current.target, delta)));
          if (then === undefined) return;
          const target = shiftTarget(then.target, current.target, delta);
          start({ ...then, target }, saved.revision);
        },
        (e: unknown) => {
          put({
            ...current,
            saving: false,
            error: userMessage(e),
            conflict: e instanceof ApiError && e.code === "transcription_conflict",
          });
        },
      );
    },
    [put, start],
  );

  const open = useCallback(
    (line: EditableLine) => {
      if (editRef.current === null) start(line, resultRef.current.revision);
      else submit(line);
    },
    [start, submit],
  );
  const change = useCallback(
    (draft: string) => {
      if (editRef.current !== null && !editRef.current.saving) put({ ...editRef.current, draft });
    },
    [put],
  );
  const save = useCallback(() => {
    submit();
  }, [submit]);
  const close = useCallback(() => {
    if (editRef.current?.saving !== true) put(null);
  }, [put]);

  const dirty = edit !== null && isChanged(edit);
  useEffect(() => {
    if (!dirty) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [dirty]);

  return { edit, open, change, save, close, closedKey };
}
