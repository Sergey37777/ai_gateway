import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

// два синтезированных голоса по очереди, 21 с (голоса macOS `say`)
const TWO_SPEAKERS = fileURLToPath(new URL("fixtures/two-speakers.wav", import.meta.url));

test("разметка спикеров: реплики, переименование, экспорт с именами", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Разметить спикеров").check();
  await page.getByLabel("Спикеров", { exact: true }).selectOption("2");
  await page.getByLabel("Аудио или видео файл").setInputFiles(TWO_SPEAKERS);
  await expect(page).toHaveURL(/#history\/[0-9a-f-]+$/);

  // сначала текст, потом разметка (первый запуск скачивает модели разметки)
  await expect(page.locator(".transcript-sheet .segments")).toContainText(/morning/i, {
    timeout: 120_000,
  });
  const legend = page.getByRole("region", { name: "Спикеры" });
  await expect(legend).toBeVisible({ timeout: 180_000 });
  await expect(legend.locator(".speaker")).toHaveCount(2);
  await expect(page.locator(".utterance")).toHaveCount(5);
  await expect(page.locator(".utterance").first()).toContainText("Спикер 1");
  await expect(page.locator(".utterance").nth(1)).toContainText("Спикер 2");

  await legend.getByRole("button", { name: "Спикер 1" }).click();
  await page.getByRole("textbox", { name: "Имя: Спикер 1" }).fill("Анна");
  await page.keyboard.press("Enter");
  await expect(page.locator(".utterance").first()).toContainText("Анна");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("button", { name: "txt" }).click();
  const content = await readFile(await (await downloadPromise).path(), "utf8");
  expect(content).toMatch(/^Анна: Good morning/);
  expect(content).toContain("Спикер 2: Sure");

  // имя сохранено на сервере
  await page.reload();
  await expect(page.getByRole("region", { name: "Спикеры" })).toContainText("Анна");
});
