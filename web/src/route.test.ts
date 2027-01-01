import { expect, test } from "vitest";
import {
  conversationHash,
  documentHash,
  hitHash,
  knowledgeHash,
  parseRoute,
  projectHash,
  proposalHash,
  recordHash,
} from "./route";

const none = {
  recordId: null,
  conversationId: null,
  documentId: null,
  questionId: null,
  searchId: null,
  projectId: null,
  knowledgeId: null,
  proposalId: null,
  at: null,
};

test("parseRoute: вкладки и запись истории", () => {
  expect(parseRoute("")).toEqual({ tab: "transcribe", ...none });
  expect(parseRoute("#transcribe")).toEqual({ tab: "transcribe", ...none });
  expect(parseRoute("#chat")).toEqual({ tab: "chat", ...none });
  expect(parseRoute("#history")).toEqual({ tab: "history", ...none });
  expect(parseRoute("#history/6f1c-aa")).toEqual({ ...none, tab: "history", recordId: "6f1c-aa" });
  expect(parseRoute("#history/")).toEqual({ tab: "history", ...none });
  expect(parseRoute("#models")).toEqual({ tab: "models", ...none });
  expect(parseRoute("#connect")).toEqual({ tab: "connect", ...none });
  expect(parseRoute("#что-то")).toEqual({ tab: "transcribe", ...none });
});

test("parseRoute: диалог чата", () => {
  expect(parseRoute("#chat/0b7e-1")).toEqual({ ...none, tab: "chat", conversationId: "0b7e-1" });
  expect(parseRoute("#chat/a%20b")).toEqual({ ...none, tab: "chat", conversationId: "a b" });
  expect(parseRoute("#chat/")).toEqual({ ...none, tab: "chat" });
});

test("recordHash и conversationHash", () => {
  expect(recordHash("6f1c")).toBe("#history/6f1c");
  expect(conversationHash("a b")).toBe("#chat/a%20b");
});

test("parseRoute: документ и вопрос к нему", () => {
  expect(parseRoute("#documents")).toEqual({ ...none, tab: "documents" });
  expect(parseRoute("#documents/")).toEqual({ ...none, tab: "documents" });
  expect(parseRoute("#documents/d%201")).toEqual({ ...none, tab: "documents", documentId: "d 1" });
  expect(parseRoute("#documents/d1/q1")).toEqual({
    ...none,
    tab: "documents",
    documentId: "d1",
    questionId: "q1",
  });
  expect(parseRoute("#documents/d1/")).toEqual({ ...none, tab: "documents", documentId: "d1" });
});

test("documentHash", () => {
  expect(documentHash("d 1")).toBe("#documents/d%201");
  expect(documentHash("d1", null)).toBe("#documents/d1");
  expect(documentHash("d1", "q 1")).toBe("#documents/d1/q%201");
});

test("parseRoute: место внутри записи, документа и диалога", () => {
  expect(parseRoute("#history/r1?t=754.2")).toEqual({
    ...none,
    tab: "history",
    recordId: "r1",
    at: 754.2,
  });
  expect(parseRoute("#documents/d1?at=1200")).toEqual({
    ...none,
    tab: "documents",
    documentId: "d1",
    at: 1200,
  });
  expect(parseRoute("#chat/c1?m=3")).toEqual({
    ...none,
    tab: "chat",
    conversationId: "c1",
    at: 3,
  });
});

test.each(["#history/r1?t=", "#history/r1?t=abc", "#history/r1?t=-5", "#history/r1?m=5"])(
  "parseRoute: %s — запись без места",
  (hash) => {
    expect(parseRoute(hash)).toEqual({ ...none, tab: "history", recordId: "r1" });
  },
);

test("parseRoute: смещение и номер сообщения — только целые", () => {
  expect(parseRoute("#documents/d1?at=1.5").at).toBeNull();
  expect(parseRoute("#chat/c1?m=1.5").at).toBeNull();
});

test("parseRoute: поиск и сохранённый ответ", () => {
  expect(parseRoute("#search")).toEqual({ ...none, tab: "search" });
  expect(parseRoute("#search/")).toEqual({ ...none, tab: "search" });
  expect(parseRoute("#search/a%201")).toEqual({ ...none, tab: "search", searchId: "a 1" });
});

test("hitHash ведёт туда, что разбирает parseRoute", () => {
  const nowhere = { start: null, char_start: null, message: null };
  const hashes = [
    hitHash({ ...nowhere, kind: "transcription", id: "r?1", start: 754.2 }),
    hitHash({ ...nowhere, kind: "document", id: "d1", char_start: 0 }),
    hitHash({ ...nowhere, kind: "conversation", id: "c1", message: 3 }),
  ];
  expect(hashes).toEqual(["#history/r%3F1?t=754.2", "#documents/d1?at=0", "#chat/c1?m=3"]);
  expect(hashes.map((hash) => parseRoute(hash).at)).toEqual([754.2, 0, 3]);
  expect(parseRoute(hashes[0] ?? "").recordId).toBe("r?1");
  expect(hitHash({ ...nowhere, kind: "transcription", id: "r1" })).toBe("#history/r1");
});

test("проекты: список и страница", () => {
  expect(parseRoute("#projects")).toMatchObject({ tab: "projects", projectId: null });
  expect(parseRoute("#projects/p%2F1")).toMatchObject({ tab: "projects", projectId: "p/1" });
  expect(projectHash("p/1")).toBe("#projects/p%2F1");
});

test("база знаний: страница и предложение", () => {
  expect(parseRoute("#knowledge")).toEqual({ ...none, tab: "knowledge" });
  expect(parseRoute(knowledgeHash("k 1"))).toEqual({
    ...none,
    tab: "knowledge",
    knowledgeId: "k 1",
  });
  expect(parseRoute(proposalHash("n 1"))).toEqual({ ...none, tab: "knowledge", proposalId: "n 1" });
  expect(parseRoute("#knowledge/proposals/")).toEqual({ ...none, tab: "knowledge" });
  const place = { start: null, char_start: 40, message: null };
  expect(hitHash({ kind: "knowledge", id: "k1", ...place })).toBe("#knowledge/k1");
});
