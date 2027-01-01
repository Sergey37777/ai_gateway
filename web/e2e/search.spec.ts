import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

const answer = (text: string) => ({
  role: "assistant",
  text,
  reasoning: "",
  status: "done",
  error: null,
  usage: null,
  model: null,
});

/** Ничего не шире экрана: страница не прокручивается вбок. */
async function expectNoOverflow(page: Page) {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra).toBe(0);
}

test("запись находится поиском и открывается на найденном месте", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Аудио или видео файл").setInputFiles(HELLO_WAV);
  await expect(page.locator(".transcript-sheet .segments")).toContainText(/hello/i, {
    timeout: 120_000,
  });
  const id = page.url().split("#history/")[1] ?? "";

  // индексация идёт в фоне раз в полминуты
  await page.getByRole("tab", { name: "Поиск" }).click();
  await page.getByRole("searchbox", { name: "Что найти" }).fill("hello");
  await page.getByRole("radio", { name: "Записи" }).check();
  const found = page.locator(`a[href^="#history/${id}?t="]`);
  await expect(async () => {
    await page.getByRole("button", { name: "Найти" }).click();
    await expect(found).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 90_000 });
  await found.click();
  await expect(page.locator(".segment-active")).toBeVisible();

  // место в середине: плеер стоит на нём и молчит
  await page.goto(`/#history/${id}?t=1.2`);
  const audio = page.locator("audio");
  await expect
    .poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime))
    .toBeCloseTo(1.2, 1);
  expect(await audio.evaluate((a: HTMLAudioElement) => a.paused)).toBe(true);
  await expect(page.locator(".segment-active")).toBeInViewport();

  // «назад» — к находкам
  await page.getByRole("tab", { name: "Поиск" }).click();
  await expect(found).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expectNoOverflow(page);

  expect((await page.request.delete(`/api/transcriptions/${id}`)).ok()).toBe(true);
});

test("переход к разделу документа, строке текста и сообщению диалога", async ({ page }) => {
  const filler = Array.from({ length: 60 }, (_, i) => `Абзац номер ${String(i)}.`);
  const markdown = `# Спека\n\n${filler.join("\n\n")}\n\n## Сроки\n\nВ марте.\n\n${filler.join("\n\n")}`;
  const plain = `${filler.join("\n")}\nВыкатываемся в марте\n${filler.join("\n")}`;
  const created: string[] = [];
  const create = async (url: string, data: object) => {
    const response = await page.request.post(url, { data });
    expect(response.ok()).toBe(true);
    const body: unknown = await response.json();
    const id = typeof body === "object" && body !== null && "id" in body ? String(body.id) : "";
    created.push(`${url}/${id}`);
    return id;
  };
  const document = (title: string, format: string, text: string) =>
    create("/api/documents", { title, filename: `${title}.md`, format, text });
  const md = await document("Поиск-md", "markdown", markdown);
  const txt = await document("Поиск-txt", "text", plain);
  const chat = await create("/api/conversations", {
    title: "Поиск-чат",
    settings: {
      model: "m",
      system_prompt: "",
      temperature: null,
      max_tokens: null,
      reasoning_effort: null,
    },
    messages: filler.flatMap((text) => [{ role: "user", text, images: [] }, answer(`${text} Да`)]),
  });

  await page.goto(`/#documents/${md}?at=${String(markdown.indexOf("## Сроки"))}`);
  await expect(page.locator(".doc-body").getByRole("heading", { name: "Сроки" })).toBeInViewport();

  await page.goto(`/#documents/${txt}?at=${String(plain.indexOf("Выкатываемся"))}`);
  await expect
    .poll(() => page.evaluate(() => window.getSelection()?.toString()))
    .toBe("Выкатываемся в марте");
  const top = await page.evaluate(
    () => window.getSelection()?.getRangeAt(0).getBoundingClientRect().top ?? -1,
  );
  expect(top).toBeGreaterThan(0);
  expect(top).toBeLessThan(720);

  await page.goto(`/#chat/${chat}?m=61`);
  await expect(page.getByText("Абзац номер 30. Да")).toBeInViewport();

  const deleted = await Promise.all(created.map((url) => page.request.delete(url)));
  expect(deleted.every((response) => response.ok())).toBe(true);
});

test("вопрос модели: ответ со ссылкой, сохранение, удалённый источник", async ({ page }) => {
  const created = await page.request.post("/api/documents", {
    data: { title: "План", filename: "a.md", format: "markdown", text: "# План\n\nВ марте." },
  });
  const document: unknown = await created.json();
  const id =
    typeof document === "object" && document !== null && "id" in document
      ? String(document.id)
      : "";
  // находки и модель подменены (документ попадает в индекс только через минуту тишины)
  await page.route("**/api/search", async (route) => {
    const hit = {
      kind: "document",
      id,
      title: "План",
      caption: "План › План",
      created_at: "2026-12-12T10:00:00Z",
      text: "# План\n\nВ марте.",
      score: 0.03,
      start: null,
      end: null,
      speakers: [],
      char_start: 0,
      char_end: 16,
      message: null,
    };
    await route.fulfill({ json: { mode: "hybrid", data: [hit] } });
  });
  await page.route("**/v1/chat/completions", async (route) => {
    const chunk = {
      id: "x",
      object: "chat.completion.chunk",
      created: 0,
      model: "m",
      choices: [{ index: 0, delta: { content: "Запуск в марте [1]." }, finish_reason: null }],
    };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
    });
  });
  await page.goto("/#search");
  await page.getByRole("searchbox", { name: "Что найти" }).fill("когда запуск");
  await page.getByRole("button", { name: "Спросить модель" }).click();
  await page.getByRole("link", { name: "[1]", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#documents/${id}\\?at=0$`));
  await expect(page.locator(".doc-body").getByText("В марте.")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#search\/.+/);
  const chats = await page.request.get("/api/conversations");
  expect(await chats.text()).not.toContain("когда запуск");

  expect((await page.request.delete(`/api/documents/${id}`)).ok()).toBe(true);
  await page.reload();
  await expect(page.getByText("Запуск в марте [1].")).toBeVisible();
  const sources = page.getByRole("region", { name: "Источники" });
  await expect(sources).toContainText("источник удалён");
  await expect(sources.getByRole("link")).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await expectNoOverflow(page);

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Удалить вопрос" }).click();
  await expect(page.getByRole("searchbox", { name: "Что найти" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Прежние вопросы" })).toHaveCount(0);
});
