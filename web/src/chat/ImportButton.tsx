import { useRef, useState } from "react";
import type { createConversation } from "../api/conversations";
import { userMessage } from "../api/errors";
import type { ApiChatSettings } from "../api/types";
import { plural } from "../documents/format";

interface Props {
  /** Настройки чата на момент импорта — как у нового чата. */
  settings: () => ApiChatSettings;
  create: typeof createConversation;
  /** Хотя бы один диалог создан — список перечитывается. */
  onDone: () => void;
}

type Busy = { kind: "reading" } | { kind: "creating"; done: number; total: number };

interface Report {
  notes: string[];
  errors: string[];
}

const MAX_ERRORS = 20;
// accept нужен до загрузки чанка импорта
const ACCEPT = ".json,.zip,application/json,application/zip";

function errorList(errors: string[]): string[] {
  if (errors.length <= MAX_ERRORS) return errors;
  return [...errors.slice(0, MAX_ERRORS), `…и ещё ${String(errors.length - MAX_ERRORS)}`];
}

function label(busy: Busy | null): string {
  if (busy === null) return "Импорт…";
  if (busy.kind === "reading") return "Чтение файла…";
  return `Импорт ${String(busy.done)}/${String(busy.total)}…`;
}

/** «Импорт…» в боковой панели чата: экспорт ChatGPT или Claude → диалоги (этап 6.3). */
export function ImportButton({ settings, create, onDone }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [report, setReport] = useState<Report>({ notes: [], errors: [] });

  const run = async (file: File) => {
    setBusy({ kind: "reading" });
    setReport({ notes: [], errors: [] });
    try {
      // разбор экспорта — отдельный чанк, грузится только при импорте
      const entry = await import("./import/entry");
      const read = await entry.readExport(file, new Date());
      if (!read.ok) {
        setReport({ notes: [], errors: [`${file.name}: ${read.message}`] });
        return;
      }
      const { conversations, empty, errors } = read.parsed;
      const total = conversations.length;
      if (total === 0) {
        setReport({ notes: ["В файле нет диалогов с сообщениями"], errors: errorList(errors) });
        return;
      }
      const count = `${String(total)} ${plural(total, "диалог", "диалога", "диалогов")}`;
      const source = entry.SOURCE_LABELS[read.source];
      if (!window.confirm(`В файле ${count} из ${source}. Импортировать?`)) return;
      const result = await entry.runImport(conversations, {
        settings: settings(),
        create,
        onProgress: (done, all) => {
          setBusy({ kind: "creating", done, total: all });
        },
      });
      const notes = [entry.summary(result, empty)];
      if (result.aborted !== null) notes.push(result.aborted);
      setReport({
        notes,
        errors: errorList([...errors, ...result.errors.map((e) => `${e.name}: ${e.message}`)]),
      });
      if (result.created > 0) onDone();
    } catch (error) {
      setReport({ notes: [], errors: [`${file.name}: ${userMessage(error)}`] });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="chat-import">
      <button
        type="button"
        className="button-secondary"
        disabled={busy !== null}
        title="Экспорт ChatGPT или Claude: zip или conversations.json"
        onClick={() => {
          fileRef.current?.click();
        }}
      >
        {label(busy)}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept={ACCEPT}
        hidden
        aria-label="Файл экспорта"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file !== undefined) void run(file);
        }}
      />
      {report.notes.length > 0 && (
        <ul className="chat-import-notes" role="status">
          {report.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {report.errors.length > 0 && (
        <ul className="chat-import-errors" role="status">
          {report.errors.map((error, index) => (
            <li key={`${String(index)}-${error}`}>{error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
