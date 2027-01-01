import { diffWords } from "./diff";

/** Ключи частей разницы: вид и смещение — стабильны, пока текст не меняется. */
function keyed<T extends { kind: string; text: string }>(parts: T[]) {
  let offset = 0;
  return parts.map((part) => {
    const key = `${part.kind}-${String(offset)}`;
    offset += part.text.length;
    return { key, part };
  });
}

/** Пословная разница: удалённое зачёркнуто, добавленное выделено. */
export function WordDiff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="doc-edit-diff">
      {keyed(diffWords(before, after)).map(({ key, part }) =>
        part.kind === "same" ? (
          <span key={key}>{part.text}</span>
        ) : part.kind === "del" ? (
          <del key={key}>{part.text}</del>
        ) : (
          <ins key={key}>{part.text}</ins>
        ),
      )}
    </pre>
  );
}
