import { expect, test } from "@playwright/test";

test("конфиг OpenCode: адрес страницы и модели шлюза", async ({ page }) => {
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { data: [] } }));
  await page.goto("/#models");
  await page.getByText("Подключить OpenCode").click();
  const text = await page.locator(".connect-config").innerText();
  const { origin } = new URL(page.url());
  const models = await page.request.get("/v1/models");
  expect(await models.text()).toContain("qwen3-0.6b");
  expect(JSON.parse(text)).toMatchObject({
    provider: {
      aigw: { options: { baseURL: `${origin}/v1` }, models: { "qwen3-0.6b": { tool_call: true } } },
    },
  });
});
