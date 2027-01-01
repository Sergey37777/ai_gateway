import { expect, test, type Page } from "@playwright/test";

const ID = "00000000-0000-4000-8000-000000000021";

/** Час встречи: длинная расшифровка со спикерами; всё, кроме неё, — настоящий шлюз. */
async function open(page: Page) {
  const words = Array.from({ length: 600 }, (_, i) => ({
    word: ` слово${String(i)}`,
    start: i * 2,
    end: i * 2 + 1.5,
  }));
  const segments = Array.from({ length: 60 }, (_, i) => ({
    id: i,
    start: i * 20,
    end: i * 20 + 19.5,
    text: words
      .slice(i * 10, i * 10 + 10)
      .map((w) => w.word)
      .join(""),
  }));
  const turns = segments.map((s, i) => ({
    start: s.start,
    end: s.end,
    speaker: i % 2 === 0 ? "S1" : "S2",
  }));
  await page.route(`**/api/transcriptions/${ID}`, (route) =>
    route.fulfill({
      json: {
        id: ID,
        status: "done",
        source: "ui",
        title:
          "Очень длинное название планёрки по запуску нового сайта — 2026-12-31 в 10.00.00.mov",
        filename: "call.m4a",
        model: "whisper-tiny",
        language: "ru",
        duration: 1200,
        progress: 1,
        queue_position: null,
        error: null,
        has_audio: false,
        retryable: false,
        created_at: "2026-12-31T10:00:00Z",
        started_at: "2026-12-31T10:00:01Z",
        finished_at: "2026-12-31T10:05:00Z",
        diarization: null,
      },
    }),
  );
  await page.route(`**/api/transcriptions/${ID}/result`, (route) =>
    route.fulfill({
      json: {
        task: "transcribe",
        language: "russian",
        duration: 1200,
        text: segments.map((s) => s.text).join(""),
        segments,
        words,
        speakers: { model: "m", turns, names: {} },
        revision: 0,
        edited: false,
      },
    }),
  );
  await page.goto(`/#history/${ID}`);
  await expect(page.locator(".utterance").first()).toBeVisible();
}

test("компьютер: текст — в первой половине окна, вопросы рядом и видны при прокрутке", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const first = await page.locator(".utterance").first().boundingBox();
  expect(first?.y).toBeLessThan(450);
  const question = page.getByRole("textbox", { name: "Вопрос о записи" });
  await question.fill("Что решили?");
  await page.locator(".utterance").nth(50).scrollIntoViewIfNeeded();
  await expect(question).toBeInViewport();
  // переключатель справа не трогает текст и набранное
  await page.getByRole("radio", { name: "Задачи" }).check();
  await expect(page.getByRole("region", { name: "Задачи и решения" })).toBeInViewport();
  await page.getByRole("radio", { name: "Вопросы" }).check();
  await expect(question).toHaveValue("Что решили?");
});

test("телефон: текст — в первой половине окна, части — переключателем", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const first = await page.locator(".utterance").first().boundingBox();
  expect(first?.y).toBeLessThan(422);
  const row = page.getByRole("button", { name: /^Править строку/ }).first();
  await row.click();
  const field = page.getByRole("textbox", { name: /^Текст строки/ });
  await field.fill("Черновик правки");
  await page.getByRole("radio", { name: "Вопросы" }).check();
  await expect(field).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Вопрос о записи" })).toBeVisible();
  // название модели читается, а не сжато до стрелки
  const model = await page.getByRole("combobox", { name: "Модель для вопроса" }).boundingBox();
  expect(model?.width).toBeGreaterThan(140);
  await page.getByRole("radio", { name: "Текст", exact: true }).check();
  await expect(field).toHaveValue("Черновик правки");
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra).toBe(0);
  // меню — лист у нижнего края, всё содержимое доступно
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await expect(page.getByRole("button", { name: "Удалить", exact: true })).toBeInViewport();
});
