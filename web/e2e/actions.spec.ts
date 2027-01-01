import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { expect, test, type APIResponse } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

const ANSWER = JSON.stringify([
  { kind: "task", text: "Прислать макеты", owner: "Анна", due: "до пятницы", time: "00:01" },
  { kind: "decision", text: "Пишем на React", owner: null, due: null, time: "00:00" },
]);

async function idOf(response: APIResponse) {
  return /"id":\s*"([^"]+)"/.exec(await response.text())?.[1] ?? "";
}

test("задачи из встречи: поиск, подтверждение, запись, удаление записи", async ({ page }) => {
  // модель подменена, остальное настоящее: распознавание, хранение, плеер
  const prompts: string[] = [];
  await page.route("**/v1/chat/completions", async (route) => {
    prompts.push(route.request().postData() ?? "");
    const chunk = {
      id: "x",
      object: "chat.completion.chunk",
      created: 0,
      model: "m",
      choices: [{ index: 0, delta: { content: ANSWER }, finish_reason: null }],
    };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
    });
  });
  const api = page.request;
  const record = await idOf(
    await api.post("/api/transcriptions", {
      multipart: {
        file: { name: "планёрка.wav", mimeType: "audio/wav", buffer: readFileSync(HELLO_WAV) },
        model: "whisper-tiny",
      },
    }),
  );
  const project = await idOf(
    await api.post("/api/projects", { data: { name: `Встречи ${String(Date.now())}` } }),
  );
  await api.put("/api/projects/materials", {
    data: { project, items: [{ kind: "transcription", id: record }] },
  });
  await expect
    .poll(async () => (await api.get(`/api/transcriptions/${record}`)).text(), { timeout: 120_000 })
    .toMatch(/"status":\s*"done"/);

  await page.goto(`/#projects/${project}`);
  const board = page.getByRole("region", { name: "Задачи и решения" });
  const tasks = page.getByRole("radio", { name: "Задачи" });
  await tasks.check();
  await board.getByRole("button", { name: "Найти в новых записях (1)" }).click();
  const proposed = board.getByRole("list", { name: "Предложено" });
  await expect(proposed.getByRole("listitem")).toHaveCount(2);
  // запись модель читает дважды: с первого раза находит не всё
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toMatch(/\[00:00\] Hello/i);
  await board.getByRole("button", { name: "Принять все (2)" }).click();
  const open = board.getByRole("list", { name: "Открытые задачи" });
  await expect(open.getByText("до пятницы")).toBeVisible();

  // правка с точной датой — на узком экране
  await page.setViewportSize({ width: 390, height: 800 });
  await open.getByRole("button", { name: "Изменить «Прислать макеты»" }).click();
  await board.getByLabel("Точная дата").fill("2020-01-15");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  await board.getByRole("button", { name: "Сохранить" }).click();
  await expect(open.getByText(/Просрочено: 15 января 2020/)).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });

  // со страницы проекта — на минуту записи; там та же задача
  await open.getByRole("link", { name: /, 00:01$/ }).click();
  await expect(page).toHaveURL(new RegExp(`#history/${record}\\?t=1$`));
  // запись открылась: до этого «Задачи» — ещё переключатель проекта
  await expect(page.getByRole("button", { name: "Действия с записью" })).toBeVisible();
  await tasks.check();
  await expect(board.getByRole("list", { name: "Решения" })).toContainText("Пишем на React");
  await board.getByRole("button", { name: "00:01", exact: true }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThanOrEqual(1);
  await board.getByRole("checkbox", { name: "Прислать макеты" }).click();
  await expect(board.getByText("Выполнено: 1")).toBeVisible();

  // записи больше нет — принятое осталось в проекте
  await api.delete(`/api/transcriptions/${record}`);
  await page.goto(`/#projects/${project}`);
  await tasks.check();
  await board.getByText("Выполнено: 1").click();
  await expect(board.getByRole("list", { name: "Выполнено" })).toContainText(/Запись «.+» удалена/);
  await api.delete(`/api/projects/${project}`);
});
