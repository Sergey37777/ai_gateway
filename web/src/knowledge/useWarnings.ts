import { useEffect, useState } from "react";
import type { KnowledgeProposal, Place, Sections } from "../api/knowledge";
import type { Api } from "./deps";
import { changed, draftOf, textOf, type Draft } from "./sections";

/** Пауза в наборе, после которой черновик проверяется. */
const PAUSE_MS = 300;

/** Только то, что меняет дополнение: прежний текст страницы уже принят. */
function news({ page }: KnowledgeProposal, draft: Draft) {
  const { title, sections } = textOf(draft);
  if (page === null) return { title, sections };
  const mine: Sections = {};
  for (const id of changed(draftOf(page), draft)) mine[id] = sections[id] ?? "";
  return { title: title === page.title ? "" : title, sections: mine };
}

/** Где в показанном тексте похожее на секрет: в правке проверяется она, а не предложение. */
export function useWarnings(
  item: KnowledgeProposal | null,
  draft: Draft | null,
  check: Api["checkSecrets"],
): readonly Place[] {
  const [found, setFound] = useState<readonly Place[] | null>(null);

  useEffect(() => {
    if (item === null || draft === null) return undefined;
    let current = true;
    const timer = window.setTimeout(() => {
      check(news(item, draft)).then(
        (places) => {
          if (current) setFound(places);
        },
        () => {
          // не проверилось — остаётся прежнее предупреждение
        },
      );
    }, PAUSE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [item, draft, check]);

  return (draft === null ? null : found) ?? item?.warnings ?? [];
}
