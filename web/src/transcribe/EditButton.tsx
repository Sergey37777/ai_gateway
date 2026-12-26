import type { EditTarget } from "../api/types";
import { formatClock } from "./exports";
import { targetKey, type EditableLine } from "./lines";

interface Props {
  target: EditTarget;
  start: number;
  text: string;
  onEdit: (line: EditableLine) => void;
}

/** «Править» в строке расшифровки; `data-edit` — чтобы вернуть фокус после правки. */
export function EditButton({ target, start, text, onEdit }: Props) {
  return (
    <button
      type="button"
      className="line-edit"
      data-edit={targetKey(target)}
      aria-label={`Править строку ${formatClock(start)}`}
      onClick={() => {
        onEdit({ target, start, text });
      }}
    >
      Править
    </button>
  );
}
