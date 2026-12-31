/** Подписи материалов проекта. */

import type { ProjectMaterial } from "../api/projects";
import { plural } from "../documents/format";
import { conversationHash, documentHash, recordHash, searchHash } from "../route";
import { KIND_LABELS } from "../search/labels";

export function kindLabel(material: ProjectMaterial): string {
  return material.answer ? "Ответ по архиву" : KIND_LABELS[material.kind];
}

export function materialHash({ kind, id, answer }: ProjectMaterial): string {
  if (answer) return searchHash(id);
  return { transcription: recordHash, document: documentHash, conversation: conversationHash }[
    kind
  ](id);
}

export function materialsLabel(n: number): string {
  return `${String(n)} ${plural(n, "материал", "материала", "материалов")}`;
}
