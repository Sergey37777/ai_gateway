import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

test("история: поиск, переименование, удаление", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Аудио или видео файл").setInputFiles(HELLO_WAV);
  await expect(page.locator(".transcript-sheet .segments")).toContainText(/hello/i, {
    timeout: 120_000,
  });
  // аудио из истории (Opus с сервера) после перезагрузки страницы
  await page.reload();
  await expect(page.locator("audio")).toBeAttached();

  await page.getByRole("button", { name: "Действия с записью" }).click();
  await page.getByRole("button", { name: "Переименовать" }).click();
  const title = page.getByRole("textbox", { name: "Название" });
  await title.fill("Проверка истории");
  await title.press("Enter");
  await expect(page.getByRole("heading", { name: "Проверка истории" })).toBeVisible();

  await page.getByRole("tab", { name: "История" }).click();
  await page.getByRole("searchbox", { name: "Поиск по истории" }).fill("hello");
  const item = page.getByRole("link", { name: /Проверка истории/ });
  await expect(item).toBeVisible();
  await expect(item).toContainText("«Hello»");

  await item.click();
  await page.getByRole("button", { name: "Действия с записью" }).click();
  page.once("dialog", (dialog) => {
    void dialog.accept();
  });
  await page.getByRole("button", { name: "Удалить" }).click();
  await expect(page).toHaveURL(/#history$/);
  await page.getByRole("searchbox", { name: "Поиск по истории" }).fill("hello");
  await expect(page.getByText("Ничего не нашлось по запросу «hello»")).toBeVisible();
});

test("текст появляется по ходу распознавания, прокрутка следует за ним", async ({ page }) => {
  const id = "00000000-0000-4000-8000-000000000001";
  const running = {
    id,
    status: "running",
    source: "ui",
    title: "Созвон",
    filename: "call.m4a",
    model: "whisper-tiny",
    language: null,
    duration: null,
    progress: 0.3,
    queue_position: null,
    error: null,
    has_audio: false,
    retryable: false,
    created_at: "2026-12-31T10:00:00Z",
    started_at: "2026-12-31T10:00:01Z",
    finished_at: null,
    diarization: null,
  };
  let ready = 40;
  await page.route(`**/api/transcriptions/${id}`, (route) => route.fulfill({ json: running }));
  await page.route(`**/api/transcriptions/${id}/partial?*`, (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get("after"));
    const segments = Array.from({ length: Math.max(0, ready - after) }, (_, i) => ({
      id: after + i,
      start: (after + i) * 5,
      end: (after + i) * 5 + 5,
      text: ` Строка ${String(after + i + 1)}.`,
    }));
    return route.fulfill({ json: { segments } });
  });
  await page.goto(`/#history/${id}`);
  const live = page.getByRole("region", { name: "Распознанный текст" });
  await expect(live.getByText("Строка 40.")).toBeInViewport();
  ready = 60;
  await expect(live.getByText("Строка 60.")).toBeInViewport();
  // читают начало — новые строки не утаскивают вниз
  await live.evaluate((box) => {
    box.scrollTop = 0;
  });
  ready = 80;
  await expect(live.getByText("Строка 80.")).toBeAttached();
  await expect(live.getByText("Строка 1.", { exact: true })).toBeInViewport();
});
