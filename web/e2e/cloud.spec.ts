import { expect, test } from "@playwright/test";

test("облачные модели: без ключа — форма и предупреждение, плохой ключ отклонён шлюзом", async ({
  page,
}) => {
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { data: [] } }));
  await page.goto("/#models");
  await expect(page.getByRole("heading", { name: "Облачные модели" })).toBeVisible();
  await page.getByLabel("Ключ OpenRouter").fill("коротко");
  await page.getByRole("button", { name: "Подключить" }).click();
  await expect(page.getByText("Это не похоже на ключ")).toBeVisible();
  const state: unknown = await (await page.request.get("/api/cloud")).json();
  expect(state).toMatchObject({ connected: false, models: [] });
});

test("уровни рассуждений — от модели: выбранный уходит в запрос", async ({ page }) => {
  // облако подменено: настоящий запрос стоил бы денег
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
  await page.goto("/#chat");
  // такое же поле есть на скрытой вкладке распознавания
  const model = page.getByRole("tabpanel", { name: "Чат" }).getByLabel("Модель", { exact: true });
  await model.selectOption("gpt-4o");
  await page.locator(".chat-settings summary").click();
  await expect(page.getByLabel("Температура")).toBeVisible();
  await expect(page.getByLabel("Рассуждения")).toHaveCount(0);
  await model.selectOption("claude");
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
  await page.getByLabel("Сообщение").fill("Привет");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Готово")).toBeVisible();
  expect(bodies).toMatchObject([{ model: "claude", reasoning_effort: "max" }]);
  // уровень сохранён вместе с диалогом
  await expect(page).toHaveURL(/#chat\/.+/);
  await page.reload();
  await page.locator(".chat-settings summary").click();
  await expect(page.getByLabel("Рассуждения")).toHaveValue("max");
});
