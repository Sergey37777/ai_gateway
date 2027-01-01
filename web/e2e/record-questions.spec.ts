import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

function sse(chunks: string[]): string {
  const events = chunks.map((content) =>
    JSON.stringify({
      id: "x",
      object: "chat.completion.chunk",
      created: 0,
      model: "m",
      choices: [{ index: 0, delta: { content }, finish_reason: null }],
    }),
  );
  return [...events, "[DONE]"].map((event) => `data: ${event}\n\n`).join("");
}

test("конспект записи: ответ с таймкодом, перемотка, сохранение на сервере", async ({ page }) => {
  // модель подменена, остальное настоящее: распознавание, хранение, плеер
  const prompts: string[] = [];
  await page.route("**/v1/chat/completions", async (route) => {
    prompts.push(route.request().postData() ?? "");
    await route.fulfill({
      contentType: "text/event-stream",
      body: sse(["Проверка ", "записи [00:01]."]),
    });
  });
  await page.goto("/");
  await page.getByLabel("Аудио или видео файл").setInputFiles(HELLO_WAV);
  await expect(page.locator(".transcript-sheet .segments")).toContainText(/hello/i, {
    timeout: 120_000,
  });
  const card = page.getByRole("region", { name: "Спросить о записи" });
  await card.getByRole("button", { name: "Конспект" }).click();
  await card.getByRole("link", { name: "00:01" }).click();
  await expect
    .poll(() => page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeGreaterThanOrEqual(1);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toMatch(/\[00:00\] Hello/i);

  // вопрос — на сервере и не попадает в список чата
  const id = page.url().split("#history/")[1] ?? "";
  await expect
    .poll(async () => {
      const list = await (await page.request.get(`/api/conversations?transcription=${id}`)).text();
      const saved = /"id":\s*"([^"]+)"/.exec(list)?.[1] ?? "";
      return (await page.request.get(`/api/conversations/${saved}`)).text();
    })
    .toContain("Проверка записи");
  await page.reload();
  await card.getByRole("button", { name: /^Конспект.+/ }).click();
  await expect(card.getByText(/Проверка записи/)).toBeVisible();
  const chats = await page.request.get("/api/conversations");
  expect(await chats.text()).not.toContain("Конспект");

  expect((await page.request.delete(`/api/transcriptions/${id}`)).ok()).toBe(true);
});
