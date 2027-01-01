import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

test("подсказка, правка строки, перезагрузка и откат", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Подсказка").fill("Postgres, Kubernetes");
  await page.getByLabel("Аудио или видео файл").setInputFiles(HELLO_WAV);
  await expect(page).toHaveURL(/#history\/[0-9a-f-]+$/);
  const text = page.locator(".transcript-sheet .segments");
  await expect(text).toContainText(/hello/i, { timeout: 120_000 });
  const recognized = (await text.textContent()) ?? "";

  const edit = page.getByRole("button", { name: /^Править строку/ }).first();
  await edit.click();
  await page.getByRole("textbox", { name: /^Текст строки/ }).fill("Привет от Ляпина");
  await page.keyboard.press("Enter");
  await expect(text).toContainText("Привет от Ляпина");
  await expect(edit).toBeFocused();

  // правка — на сервере: переживает перезагрузку, видна в экспорте и поиске
  await page.reload();
  await expect(text).toContainText("Привет от Ляпина");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("button", { name: "srt" }).click();
  expect(await readFile(await (await downloadPromise).path(), "utf8")).toContain(
    "Привет от Ляпина",
  );
  const id = page.url().split("#history/")[1] ?? "";
  const found = await page.request.get("/api/transcriptions?q=Ляпина");
  expect(await found.text()).toContain(id);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("button", { name: "Вернуть исходный текст" }).click();
  await expect(text).toHaveText(recognized);
  await expect(page.getByText("Текст исправлен")).toBeHidden();

  // подсказка запомнилась в браузере
  await page.goto("/");
  await expect(page.getByLabel("Подсказка")).toHaveValue("Postgres, Kubernetes");

  // за собой: запись с «Hello» мешает поиску в history.spec.ts
  expect((await page.request.delete(`/api/transcriptions/${id}`)).ok()).toBe(true);
});
