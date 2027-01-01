import type { Sections } from "../api/knowledge";
import { labelOf } from "./sections";

/** Чего не хватает, чтобы решению можно было доверять. */
export function Missing({ sections }: { sections: Sections }) {
  const missing = (["verification", "applies_to"] as const).filter(
    (id) => sections[id] === undefined,
  );
  if (missing.length === 0) return null;
  return (
    <p className="muted small">
      Не указано: {missing.map((id) => labelOf(id).toLowerCase()).join(", ")}.
    </p>
  );
}
