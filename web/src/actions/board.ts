/** Список задач и решений: порядок, фильтр, повторы и сроки. */

import type { ActionItem, FoundAction } from "../api/actions";
import { nearby, unlike, type Alike, type Pair } from "./meaning";
import { similar } from "./similar";

export interface Sections {
  proposed: ActionItem[];
  open: ActionItem[];
  decisions: ActionItem[];
  done: ActionItem[];
  rejected: ActionItem[];
}

function sameOwner(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Задачи с датой — ближайшие первыми, остальные за ними по порядку появления. */
function byDate(a: ActionItem, b: ActionItem): number {
  if (a.due_date === b.due_date) return 0;
  if (a.due_date === null) return 1;
  if (b.due_date === null) return -1;
  return a.due_date < b.due_date ? -1 : 1;
}

/** `owner: null` — все; пусто — без ответственного. Решения ни за кем не числятся и видны всегда. */
export function sections(items: readonly ActionItem[], owner: string | null): Sections {
  const shown = items.filter(
    (item) => owner === null || item.kind === "decision" || sameOwner(item.owner, owner),
  );
  const accepted = shown.filter((item) => item.status === "open");
  return {
    proposed: shown.filter((item) => item.status === "proposed"),
    open: accepted.filter((item) => item.kind === "task").toSorted(byDate),
    decisions: accepted.filter((item) => item.kind === "decision"),
    done: shown.filter((item) => item.status === "done"),
    rejected: shown.filter((item) => item.status === "rejected"),
  };
}

/** Ответственные по алфавиту; пустая строка — есть задачи без ответственного. */
export function ownersOf(items: readonly ActionItem[]): string[] {
  const owners: string[] = [];
  for (const { kind, status, owner } of items) {
    if (kind !== "task" || status === "rejected") continue;
    if (!owners.some((known) => sameOwner(known, owner))) owners.push(owner);
  }
  return owners.toSorted((a, b) => a.localeCompare(b, "ru"));
}

interface Said {
  text: string;
  start: number | null;
}

function sameWords(item: ActionItem, text: string): boolean {
  return similar(item.text, text) || (item.original !== "" && similar(item.original, text));
}

/** Как это назвала модель, пока текст не поправили. */
function said({ original, text, start }: ActionItem): Said {
  return { text: original === "" ? text : original, start };
}

function sameMeaning(a: Said, b: Said, alike: Alike): boolean {
  return nearby(a.start, b.start) && alike(a.text, b.text);
}

/** С чем сравнивать предложение: с разобранным и с предложенным раньше в других записях. */
function rivals(items: readonly ActionItem[], index: number): ActionItem[] {
  const item = items[index];
  if (item?.status !== "proposed") return [];
  return items.filter(
    (known, at) =>
      known.transcription !== item.transcription && (known.status !== "proposed" || at < index),
  );
}

/** Предложения, похожие на пункт другой записи: ту же встречу могли распознать дважды. */
export function repeats(
  items: readonly ActionItem[],
  alike: Alike = unlike,
): Map<string, ActionItem> {
  const found = new Map<string, ActionItem>();
  items.forEach((item, index) => {
    const others = rivals(items, index);
    const other =
      others.find((known) => sameWords(known, item.text)) ??
      others.find((known) => sameMeaning(said(known), said(item), alike));
    if (other !== undefined) found.set(item.id, other);
  });
  return found;
}

/** Пары для `repeats`, о которых слова ничего не сказали: их сравнивают по смыслу. */
export function unclearItems(items: readonly ActionItem[]): Pair[] {
  return items.flatMap((item, index) => {
    const others = rivals(items, index);
    if (others.some((known) => sameWords(known, item.text))) return [];
    return others
      .filter((known) => nearby(known.start, item.start))
      .map((known): Pair => [said(known).text, said(item).text]);
  });
}

/** Без того, что в списке этой записи уже есть, в любом состоянии. */
export function withoutKnown(
  found: readonly FoundAction[],
  items: readonly ActionItem[],
  alike: Alike = unlike,
): FoundAction[] {
  const fresh: FoundAction[] = [];
  for (const action of found) {
    const known =
      items.some(
        (item) => sameWords(item, action.text) || sameMeaning(said(item), action, alike),
      ) || fresh.some((earlier) => sameMeaning(earlier, action, alike));
    if (!known) fresh.push(action);
  }
  return fresh;
}

/** Пары для `withoutKnown`, о которых слова ничего не сказали. */
export function unclearFound(found: readonly FoundAction[], items: readonly ActionItem[]): Pair[] {
  const fresh = withoutKnown(found, items);
  return fresh.flatMap((action, index) =>
    [...items.map(said), ...fresh.slice(0, index)]
      .filter((known) => nearby(known.start, action.start))
      .map((known): Pair => [known.text, action.text]),
  );
}

function two(n: number): string {
  return String(n).padStart(2, "0");
}

function localDay(date: Date): string {
  return `${String(date.getFullYear())}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function isOverdue(item: ActionItem, now: Date): boolean {
  return item.status === "open" && item.due_date !== null && item.due_date < localDay(now);
}

const DAY = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long" });
const FULL_DAY = new Intl.DateTimeFormat("ru", { day: "numeric", month: "long", year: "numeric" });

/** `2027-01-14` → «14 января», другой год — с годом. */
export function formatDay(day: string, now: Date): string {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const value = new Date(year, month - 1, date);
  return (year === now.getFullYear() ? DAY : FULL_DAY).format(value);
}
