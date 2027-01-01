import { expect, test, type Page } from "@playwright/test";

test("облачные модели: без ключа — форма и предупреждение, плохой ключ отклонён шлюзом", async ({
  page,
}) => {
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { data: [] } }));
  await page.goto("/#models");
  await page.getByRole("radio", { name: "Облако и шлюзы" }).check();
  await expect(page.getByRole("heading", { name: "Облачные модели" })).toBeVisible();
  await page.getByLabel("Ключ OpenRouter").fill("коротко");
  await page.getByRole("button", { name: "Подключить" }).click();
  await expect(page.getByText("Это не похоже на ключ")).toBeVisible();
  const state: unknown = await (await page.request.get("/api/cloud")).json();
  expect(state).toMatchObject({ connected: false, models: [] });
});

/** Claude и GPT-4o в списке моделей; ответы подменены: настоящий запрос стоил бы денег. */
async function fakeCloud(page: Page): Promise<unknown[]> {
  await page.route("**/ui/config", async (route) => {
    const config = await (await route.fetch()).text();
    const cloud = { kind: "chat", context_length: 200_000, cloud: true };
    const efforts = ["low", "medium", "high", "xhigh", "max"];
    const claude = { ...cloud, id: "claude", efforts, default_effort: "medium" };
    const gpt = { ...cloud, id: "gpt-4o", efforts: [] };
    const models = `"models":[${JSON.stringify(claude)},${JSON.stringify(gpt)},`;
    expect(config).toContain('"models":[');
    await route.fulfill({
      contentType: "application/json",
      body: config.replace('"models":[', models),
    });
  });
  const bodies: unknown[] = [];
  await page.route("**/v1/chat/completions", async (route) => {
    bodies.push(route.request().postDataJSON());
    const delta = { index: 0, delta: { content: "Готово" }, finish_reason: null };
    const chunk = { id: "1", object: "chat.completion.chunk", model: "claude", choices: [delta] };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`,
    });
  });
  return bodies;
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "Действия с диалогом" }).click();
  await page.getByRole("button", { name: "Настройки ответа" }).click();
}

test("уровни рассуждений — от модели: выбранный уходит в запрос", async ({ page }) => {
  const bodies = await fakeCloud(page);
  await page.goto("/#chat");
  // такое же поле есть на скрытой вкладке распознавания
  const model = page.getByRole("tabpanel", { name: "Чат" }).getByLabel("Модель", { exact: true });
  await model.selectOption("gpt-4o");
  await openSettings(page);
  await expect(page.getByLabel("Температура")).toBeVisible();
  await expect(page.getByLabel("Рассуждения")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await model.selectOption("claude");
  await openSettings(page);
  const effort = page.getByLabel("Рассуждения");
  await expect(effort.locator("option")).toHaveText([
    "по умолчанию (medium)",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
  await effort.selectOption("max");
  await page.getByRole("button", { name: "Готово" }).click();
  await page.getByLabel("Сообщение").fill("Привет");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Готово")).toBeVisible();
  expect(bodies).toMatchObject([{ model: "claude", reasoning_effort: "max" }]);
  // уровень сохранён вместе с диалогом
  await expect(page).toHaveURL(/#chat\/.+/);
  await page.reload();
  await openSettings(page);
  await expect(page.getByLabel("Рассуждения")).toHaveValue("max");
});

test("вопрос к архиву: свой уровень рассуждений, на телефоне помещается", async ({ page }) => {
  const bodies = await fakeCloud(page);
  // находка подменена: документ попадает в индекс только через минуту тишины
  await page.route("**/api/search", async (route) => {
    const hit = {
      kind: "document",
      id: "00000000-0000-4000-8000-000000000001",
      title: "План",
      caption: "План",
      created_at: "2026-12-12T10:00:00Z",
      text: "Запуск в марте, бюджет утверждён.",
      score: 0.03,
      start: null,
      end: null,
      speakers: [],
      char_start: 0,
      char_end: 33,
      message: null,
    };
    await route.fulfill({ json: { mode: "hybrid", data: [hit] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#search");
  const panel = page.getByRole("tabpanel", { name: "Поиск" });
  await panel.getByText(/^Ответ модели/).click();
  await panel.getByLabel("Модель для ответа").selectOption("claude");
  await panel.getByLabel("Рассуждения").selectOption("xhigh");
  const overflow = () =>
    page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
  expect(await overflow()).toBe(0);
  await panel.getByLabel("Что найти").fill("запуск");
  await panel.getByRole("button", { name: "Спросить модель" }).click();
  await expect(panel.getByText("Готово")).toBeVisible();
  expect(bodies).toMatchObject([{ model: "claude", reasoning_effort: "xhigh" }]);
  await expect(panel.getByLabel("Рассуждения")).toHaveValue("xhigh");
  expect(await overflow()).toBe(0);
});
