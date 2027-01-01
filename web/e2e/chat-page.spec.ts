import { expect, test, type Page } from "@playwright/test";

/** Страница чата (этап 20): ничего написанного не теряется, переписке — почти весь экран. */

/** Модель отвечает «Ответ N» — по порядку запросов. */
async function fakeModel(page: Page) {
  let count = 0;
  await page.route("**/v1/chat/completions", async (route) => {
    count += 1;
    const choices = [
      {
        index: 0,
        delta: { role: "assistant", content: `Ответ ${String(count)}` },
        finish_reason: null,
      },
    ];
    const chunk = { id: "1", object: "chat.completion.chunk", created: 0, model: "x", choices };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
    });
  });
}

async function ask(page: Page, text: string, answer: string) {
  const input = page.getByLabel("Сообщение");
  await input.fill(text);
  await input.press("Enter");
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
}

async function saved(page: Page) {
  await expect(page).toHaveURL(/#chat\/[0-9a-f-]+$/);
  await expect(page.getByText("Сохранение…")).toHaveCount(0);
}

test("правка в середине не стирает продолжение и после перезагрузки", async ({ page }) => {
  await fakeModel(page);
  await page.goto("/#chat");
  await ask(page, "Первый вопрос", "Ответ 1");
  await ask(page, "Второй вопрос", "Ответ 2");
  await page.getByRole("button", { name: "Изменить" }).first().click();
  await page.getByLabel("Изменить сообщение").fill("Первый иначе");
  await page.locator(".message-editing").getByRole("button", { name: "Отправить" }).click();
  await expect(page.getByText("Ответ 3", { exact: true })).toBeVisible();
  await expect(page.getByText("Второй вопрос")).toHaveCount(0);
  await saved(page);

  await page.reload();
  await expect(page.getByText("Ответ 3", { exact: true })).toBeVisible();
  const question = page.getByRole("group", { name: "Варианты вопроса" });
  await expect(question).toContainText("2 из 2");
  await question.getByRole("button", { name: "Предыдущий вариант" }).click();
  await expect(page.getByText("Ответ 2", { exact: true })).toBeVisible();
  await expect(page.getByText("Второй вопрос")).toBeVisible();

  // новый ответ — ещё один вариант, выбранное запоминается
  await page.getByRole("button", { name: "Ответить заново" }).click();
  await expect(page.getByText("Ответ 4", { exact: true })).toBeVisible();
  const answer = page.getByRole("group", { name: "Варианты ответа" });
  await expect(answer).toContainText("2 из 2");
  await answer.getByRole("button", { name: "Предыдущий вариант" }).click();
  await expect(page.getByText("Ответ 2", { exact: true })).toBeVisible();
  await saved(page);
  await page.reload();
  await expect(page.getByText("Ответ 2", { exact: true })).toBeVisible();
  await expect(answer).toContainText("1 из 2");
});

test("черновик переживает переход и перезагрузку", async ({ page }) => {
  await fakeModel(page);
  await page.goto("/#chat");
  await ask(page, "Диалог с черновиком", "Ответ 1");
  await saved(page);
  const input = page.getByLabel("Сообщение");
  await input.fill("недописанное");
  await page.getByRole("button", { name: "Новый чат" }).click();
  await expect(input).toHaveValue("");
  const link = page.getByRole("link", { name: /Диалог с черновиком/ }).first();
  await expect(link).toContainText("Черновик");
  await page.reload();
  await link.click();
  await expect(input).toHaveValue("недописанное");
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`экран ${String(size.width)}×${String(size.height)}: место, конец диалога, «Вниз»`, async ({
    page,
    request,
  }) => {
    const text = Array.from({ length: 30 }, (_, i) => `Абзац ${String(i)}.`).join("\n\n");
    const reply = { role: "assistant", text, status: "done", model: "x" };
    const short = { ...reply, text: "Короткий", variants: { index: 1, others: [[reply]] } };
    const created = await request.post("/api/conversations", {
      data: {
        title: "Длинный диалог с очень длинным названием, которое не помещается",
        settings: { model: "qwen3-0.6b" },
        messages: [{ role: "user", text: "?" }, reply, { role: "user", text: "Ещё" }, short],
      },
    });
    expect(created.ok()).toBe(true);
    await page.setViewportSize(size);
    await page.goto("/#chat");
    if (size.width < 800) {
      await page.getByRole("button", { name: "Диалоги", exact: true }).click();
    }
    await page
      .getByRole("link", { name: /^Длинный диалог/ })
      .first()
      .click();
    // список на телефоне уезжает не сразу и пока закрывает собой кнопки
    if (size.width < 800) await expect(page.locator(".chat-sidebar")).toBeHidden();
    const box = page.locator(".chat-scroll");
    await expect(page.getByText("Короткий", { exact: true })).toBeInViewport();
    const share = await box.evaluate((e) => e.clientHeight / window.innerHeight);
    expect(share).toBeGreaterThan(0.75);
    // ничего не вылезает вбок, страница целиком не прокручивается
    const overflow = await page.evaluate(() => {
      const { scrollWidth, scrollHeight } = document.documentElement;
      return [scrollWidth - window.innerWidth, scrollHeight - window.innerHeight];
    });
    expect(Math.max(...overflow)).toBeLessThanOrEqual(0);

    // короткий вариант сменяется длинным: сообщение остаётся на месте, вид не улетает в конец
    const answer = page.locator(".message").nth(3);
    const before = await answer.boundingBox();
    await answer.getByRole("button", { name: "Предыдущий вариант" }).click();
    await expect(answer.getByText("Абзац 0.")).toBeInViewport();
    const after = await answer.boundingBox();
    expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThan(2);

    const down = page.getByRole("button", { name: "Вниз" });
    await down.click();
    await expect(down).toHaveCount(0);
    await expect(answer.getByText("Абзац 29.")).toBeInViewport();

    // поле растёт вместе с текстом, конец переписки остаётся виден
    const input = page.getByLabel("Сообщение");
    const low = (await input.boundingBox())?.height ?? 0;
    await input.fill("строка\n".repeat(6));
    expect((await input.boundingBox())?.height ?? 0).toBeGreaterThan(low * 2);
    await expect(answer.getByText("Абзац 29.")).toBeInViewport();
  });
}

test("телефон: список диалогов закрывается нажатием мимо и Esc", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#chat");
  const fresh = page.getByRole("button", { name: "Новый чат" });
  await expect(fresh).toBeHidden();
  const opener = page.getByRole("button", { name: "Диалоги", exact: true });
  await opener.click();
  await expect(fresh).toBeVisible();
  await page.mouse.click(375, 600);
  await expect(fresh).toBeHidden();
  await opener.click();
  await page.keyboard.press("Escape");
  await expect(fresh).toBeHidden();
  await page.getByRole("button", { name: "Действия с диалогом" }).click();
  await page.getByRole("button", { name: "Настройки ответа" }).click();
  await expect(page.getByLabel("Температура")).toBeVisible();
});
