import { afterEach, expect, test, vi } from "vitest";
import { page, proposal } from "../knowledge/fixtures";
import {
  acceptProposal,
  deletePage,
  getPage,
  getProposal,
  getVersion,
  listKnowledge,
  rejectProposal,
  restoreVersion,
  savePage,
  setPageProject,
} from "./knowledge";

function stub(body: unknown, status = 200) {
  const mock = vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(status === 204 ? null : JSON.stringify(body), { status })),
  );
  vi.stubGlobal("fetch", mock);
  return () => {
    const [url, init] = mock.mock.calls[0] ?? [];
    const sent = init?.body;
    const parsed: unknown = typeof sent === "string" ? JSON.parse(sent) : undefined;
    return [init?.method ?? "GET", url, parsed];
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const TEXT = { title: "Docker", sections: { problem: "1", solution: "2" } };

test("список: страницы и предложения", async () => {
  const head = { id: "k1", title: "Docker", project: null, revision: 2, updated_at: "2027" };
  const waiting = { id: "n1", page: null, title: "Новая", author: "Claude", created_at: "2027" };
  stub({ pages: [head], proposals: [waiting] });
  expect(await listKnowledge()).toEqual({ pages: [head], proposals: [waiting] });
  stub({ pages: [{ id: 1 }], proposals: [] });
  await expect(listKnowledge()).rejects.toThrow("Некорректный ответ сервера");
});

test("страница и предложение разбираются целиком", async () => {
  stub(page());
  expect(await getPage("k 1")).toEqual(page());
  stub(proposal({ page: page(), base_revision: 1, similar: [{ id: "k2", title: "Другая" }] }));
  const found = await getProposal("n1");
  expect(found.page).toEqual(page());
  expect(found.similar).toEqual([{ id: "k2", title: "Другая" }]);
});

test.each([{ ...page(), sections: [] }, { ...page(), versions: null }, 1])(
  "испорченная страница — понятная ошибка",
  async (broken) => {
    stub(broken);
    await expect(getPage("k1")).rejects.toThrow("Некорректный ответ сервера");
  },
);

test("незнакомый раздел пропускается, а не ломает страницу", async () => {
  stub({ ...page(), sections: { ...page().sections, later: "x" } });
  expect((await getPage("k1")).sections).toEqual(page().sections);
});

test("запросы на изменение", async () => {
  let sent = stub(page());
  await savePage("k 1", 1, TEXT);
  expect(sent()).toEqual(["PUT", "/api/knowledge/pages/k%201", { revision: 1, ...TEXT }]);
  sent = stub(page());
  await restoreVersion("k1", 3, 1);
  expect(sent()).toEqual(["POST", "/api/knowledge/pages/k1/restore", { revision: 3, version: 1 }]);
  sent = stub(page());
  await setPageProject("k1", null);
  expect(sent()).toEqual(["PUT", "/api/knowledge/pages/k1/project", { project: null }]);
  sent = stub(page());
  await acceptProposal("n1", null, TEXT, "p1");
  expect(sent()).toEqual([
    "POST",
    "/api/knowledge/proposals/n1/accept",
    { revision: null, ...TEXT, project: "p1" },
  ]);
  sent = stub(null, 204);
  await rejectProposal("n1");
  expect(sent()).toEqual(["DELETE", "/api/knowledge/proposals/n1", undefined]);
  sent = stub(null, 204);
  await deletePage("k1");
  expect(sent()).toEqual(["DELETE", "/api/knowledge/pages/k1", undefined]);
  sent = stub({ ...page().versions[0], ...TEXT, text: "# Docker" });
  expect((await getVersion("k1", 1)).text).toBe("# Docker");
  expect(sent()).toEqual(["GET", "/api/knowledge/pages/k1/versions/1", undefined]);
});
