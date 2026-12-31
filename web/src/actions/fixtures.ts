import type { ActionItem } from "../api/actions";

export function action(change: Partial<ActionItem> = {}): ActionItem {
  return {
    id: "a1",
    kind: "task",
    status: "open",
    text: "Прислать макеты",
    owner: "Анна",
    due: "",
    due_date: null,
    start: 12,
    original: change.text ?? "Прислать макеты",
    source: "",
    transcription: "r1",
    ...change,
  };
}
