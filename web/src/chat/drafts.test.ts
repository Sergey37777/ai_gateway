import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DraftStore } from "./drafts";

const IMAGE = { name: "кот.png", dataUrl: "data:image/png;base64,AA==" };

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("текст переживает перезагрузку, картинки — только переход между диалогами", () => {
  const drafts = new DraftStore();
  drafts.set("a", { text: "недописано", images: [IMAGE] });
  drafts.set(null, { text: "новый", images: [] });
  expect(drafts.get("a")).toEqual({ text: "недописано", images: [IMAGE] });
  const reloaded = new DraftStore();
  expect(reloaded.get("a")).toEqual({ text: "недописано", images: [] });
  expect(reloaded.get(null).text).toBe("новый");
  expect(reloaded.get("b")).toEqual({ text: "", images: [] });
});

test("пустой черновик убирается, отметки — только у диалогов", () => {
  const drafts = new DraftStore();
  drafts.set("a", { text: "x", images: [] });
  drafts.set("b", { text: "", images: [IMAGE] });
  drafts.set(null, { text: "новый", images: [] });
  expect([...drafts.marked()].toSorted()).toEqual(["a", "b"]);
  drafts.set("a", { text: "  \n", images: [] });
  drafts.remove("b");
  expect([...drafts.marked()]).toEqual([]);
});

test("черновик нового чата переходит к созданному диалогу", () => {
  const drafts = new DraftStore();
  drafts.set(null, { text: "следующий вопрос", images: [IMAGE] });
  drafts.move(null, "a");
  expect(drafts.get("a")).toEqual({ text: "следующий вопрос", images: [IMAGE] });
  expect(drafts.get(null).text).toBe("");
});

test("хранится не больше 50 последних", () => {
  const drafts = new DraftStore();
  for (let i = 0; i < 52; i += 1) drafts.set(`d${String(i)}`, { text: "x", images: [] });
  const marked = new DraftStore().marked();
  expect(marked.size).toBe(50);
  expect(marked.has("d1")).toBe(false);
  expect(marked.has("d51")).toBe(true);
});

test("хранилище недоступно или испорчено — черновики живут до перезагрузки", () => {
  window.localStorage.setItem("aigw.chat.drafts", "{не json");
  expect(new DraftStore().get("a").text).toBe("");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("нет места", "QuotaExceededError");
  });
  const drafts = new DraftStore();
  drafts.set("a", { text: "длинный", images: [] });
  expect(drafts.get("a").text).toBe("длинный");
});
