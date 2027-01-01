import { expect, test } from "vitest";
import type { FoundAction } from "../api/actions";
import {
  formatDay,
  isOverdue,
  ownersOf,
  repeats,
  sections,
  unclearFound,
  unclearItems,
  withoutKnown,
} from "./board";
import { action } from "./fixtures";

function found(text: string, start: number | null = null): FoundAction {
  return { kind: "task", text, owner: "", due: "", start };
}

const BRIGHT = "Сделать бегунок более ярким";
const COLOR = "Выделить бегунок другим цветом";
const alike = (a: string, b: string) =>
  [a, b].toSorted().join() === [BRIGHT, COLOR].toSorted().join();

test("пункты раскладываются по состоянию, срочное — первым", () => {
  const items = [
    action({ id: "1" }),
    action({ id: "2", due_date: "2027-02-01" }),
    action({ id: "3", due_date: "2027-01-15" }),
    action({ id: "4", status: "proposed" }),
    action({ id: "5", kind: "decision" }),
    action({ id: "6", status: "done" }),
    action({ id: "7", status: "rejected", kind: "decision" }),
  ];
  const { proposed, open, decisions, done, rejected } = sections(items, null);
  const ids = (list: typeof items) => list.map((item) => item.id);
  expect({
    proposed: ids(proposed),
    open: ids(open),
    decisions: ids(decisions),
    done: ids(done),
    rejected: ids(rejected),
  }).toEqual({
    proposed: ["4"],
    open: ["3", "2", "1"],
    decisions: ["5"],
    done: ["6"],
    rejected: ["7"],
  });
});

test("фильтр по ответственному не прячет решения", () => {
  const items = [
    action({ id: "1", owner: "Анна" }),
    action({ id: "2", owner: "пётр" }),
    action({ id: "3", owner: "Пётр" }),
    action({ id: "4", owner: "" }),
    action({ id: "5", kind: "decision", owner: "" }),
    action({ id: "6", status: "rejected", owner: "Чужой" }),
  ];
  expect(ownersOf(items)).toEqual(["", "Анна", "пётр"]);
  expect(sections(items, "Пётр").open.map((i) => i.id)).toEqual(["2", "3"]);
  expect(sections(items, "").open.map((i) => i.id)).toEqual(["4"]);
  expect(sections(items, "Анна").decisions).toHaveLength(1);
});

test("повтор — похожее из другой записи; первое предложение повтором не считается", () => {
  const items = [
    action({ id: "1", status: "proposed", transcription: "r1" }),
    action({ id: "2", status: "proposed", transcription: "r2" }),
    action({ id: "3", status: "proposed", transcription: "r2", text: "Позвонить Петру" }),
    action({ id: "4", status: "done", transcription: "r3", text: "Позвонить Петру" }),
    action({ id: "5", status: "proposed", transcription: "r3", text: "Написать отчёт о марте" }),
  ];
  expect([...repeats(items)].map(([id, other]) => [id, other.id])).toEqual([
    ["2", "1"],
    ["3", "4"],
  ]);
});

test("просмотренное раньше второй раз не предлагается", () => {
  const items = [
    // текст поправили — узнаётся и по тому, что сказала модель
    action({ text: "Отправить дизайн заказчику", original: "Прислать макеты" }),
    action({ status: "rejected", text: "Позвонить Петру", original: "Позвонить Петру" }),
    // непринятое остаётся в списке — второй раз не нужно
    action({ status: "proposed", text: "Написать отчёт", original: "Написать отчёт" }),
  ];
  const all = ["Прислать макеты", "Позвонить Петру", "Написать отчёт", "Купить билеты"];
  expect(
    withoutKnown(
      all.map((text) => found(text)),
      items,
    ).map((i) => i.text),
  ).toEqual(["Купить билеты"]);
});

test("сказанное другими словами узнаётся, если оно из того же места записи", () => {
  const items = [action({ text: BRIGHT, original: BRIGHT, start: 593 })];
  const near = [found(COLOR, 596), found("Позвонить Петру", 596)];
  expect(unclearFound(near, items)).toEqual([
    [BRIGHT, COLOR],
    [BRIGHT, "Позвонить Петру"],
    [COLOR, "Позвонить Петру"],
  ]);
  expect(withoutKnown(near, items, alike).map((i) => i.text)).toEqual(["Позвонить Петру"]);
  // в другом месте — другое дело, и спрашивать о нём незачем
  const far = [found(COLOR, 700), found(COLOR)];
  expect(unclearFound(far.slice(0, 1), items)).toEqual([]);
  expect(withoutKnown(far.slice(0, 1), items, alike)).toHaveLength(1);
  expect(withoutKnown(far.slice(1), items, alike)).toHaveLength(1);
});

test("ту же встречу распознали дважды — повтор узнаётся и другими словами", () => {
  const items = [
    action({ id: "1", status: "open", transcription: "r1", text: BRIGHT, start: 593 }),
    action({ id: "2", status: "proposed", transcription: "r2", text: COLOR, start: 596 }),
    action({ id: "3", status: "proposed", transcription: "r2", text: COLOR, start: 20 }),
  ];
  expect(unclearItems(items)).toEqual([[BRIGHT, COLOR]]);
  expect(repeats(items).size).toBe(0);
  expect([...repeats(items, alike)].map(([id, other]) => [id, other.id])).toEqual([["2", "1"]]);
});

test("срок: просрочен со следующего дня и только у открытой задачи", () => {
  const now = new Date(2027, 0, 15, 23, 0);
  expect(isOverdue(action({ due_date: "2027-01-14" }), now)).toBe(true);
  expect(isOverdue(action({ due_date: "2027-01-15" }), now)).toBe(false);
  expect(isOverdue(action({ due_date: "2027-01-14", status: "done" }), now)).toBe(false);
  expect(isOverdue(action(), now)).toBe(false);
  expect(formatDay("2027-01-14", now)).toBe("14 января");
  expect(formatDay("2028-01-14", now)).toBe("14 января 2028 г.");
});
