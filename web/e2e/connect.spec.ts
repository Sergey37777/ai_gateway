import { expect, test } from "@playwright/test";

test("конфиг OpenCode: адрес страницы и модели шлюза", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Подключение" }).click();
  await expect(page.getByRole("heading", { name: "Подключение OpenCode" })).toBeVisible();
  const text = await page.locator(".connect-config").innerText();
  const { origin } = new URL(page.url());
  const models = await page.request.get("/v1/models");
  expect(await models.text()).toContain("qwen3-0.6b");
  expect(JSON.parse(text)).toMatchObject({
    provider: {
      aigw: {
        options: { baseURL: `${origin}/v1` },
        models: {
          "qwen3-0.6b": { tool_call: true, variants: { low: { reasoningEffort: "low" } } },
        },
      },
    },
  });
});

test("инструкция помещается на экран телефона", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/#connect");
  await expect(page.getByRole("heading", { name: "Если не работает" })).toBeVisible();
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(0);
});
