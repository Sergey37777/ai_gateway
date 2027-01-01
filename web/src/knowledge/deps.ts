import type * as knowledgeApi from "../api/knowledge";
import { ApiError } from "../api/errors";
import type { Draft } from "./sections";

/** API экрана: в тестах подменяется. */
export type Api = Pick<
  typeof knowledgeApi,
  | "getPage"
  | "getProposal"
  | "acceptProposal"
  | "rejectProposal"
  | "checkSecrets"
  | "savePage"
  | "deletePage"
  | "setPageProject"
  | "getVersion"
  | "restoreVersion"
>;

/** Несохранённая форма: её держит экран, чтобы переходы текст не теряли. */
export interface DraftProps {
  draft: Draft | null;
  /** `touched: false` — форму только открыли. */
  onDraft: (draft: Draft | null, touched?: boolean) => void;
}

export function isGone(error: unknown): boolean {
  return error instanceof ApiError && error.code === "knowledge_not_found";
}

export function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.code === "knowledge_conflict";
}
