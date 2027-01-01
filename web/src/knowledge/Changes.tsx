import { WordDiff } from "../documents/WordDiff";
import { changed, labelOf, type Draft } from "./sections";

/** Чем новый текст отличается от нынешней страницы: только изменённые разделы. */
export function Changes({ before, after }: { before: Draft; after: Draft }) {
  const sections = changed(before, after);
  const renamed = before.title.trim() !== after.title.trim();
  return (
    <section className="stack knowledge-changes" aria-label="Изменения">
      {renamed && (
        <div>
          <h3>Название</h3>
          <WordDiff before={before.title} after={after.title} />
        </div>
      )}
      {sections.map((id) => (
        <div key={id}>
          <h3>{labelOf(id)}</h3>
          <WordDiff before={before.sections[id].trim()} after={after.sections[id].trim()} />
        </div>
      ))}
      {!renamed && sections.length === 0 && (
        <p className="muted">Отличий от нынешней страницы нет.</p>
      )}
    </section>
  );
}
