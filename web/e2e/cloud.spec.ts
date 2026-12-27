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
