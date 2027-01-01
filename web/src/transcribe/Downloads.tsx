import type { Transcription } from "../api/types";
import { EXPORT_FORMATS, EXPORTERS, type ExportFormat } from "./exports";

interface Props {
  result: Transcription;
  /** Имя скачиваемого файла без расширения. */
  name: string;
  onDone: () => void;
}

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

/** Скачивание расшифровки — строка меню записи. */
export function Downloads({ result, name, onDone }: Props) {
  return (
    <div className="menu-row" role="group" aria-label="Скачать">
      <span>Скачать</span>
      {EXPORT_FORMATS.map((format) => (
        <button
          key={format}
          type="button"
          className="button-chip"
          onClick={() => {
            download(EXPORTERS[format](result), `${name}.${format}`, MIME[format]);
            onDone();
          }}
        >
          {format}
        </button>
      ))}
    </div>
  );
}
