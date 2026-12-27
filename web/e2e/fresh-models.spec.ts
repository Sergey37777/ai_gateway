import { expect, test } from "@playwright/test";

test("модель, добавленная в другом окне, появляется в чате без перезагрузки", async ({ page }) => {
  let added = false;
  await page.route("**/ui/config", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    const extra = '"models":[{"id":"new-cloud","kind":"chat","cloud":true},';
    await route.fulfill({ response, body: added ? body.replace('"models":[', extra) : body });
  });
  await page.goto("/#chat");
  const options = page.locator("#chat-model option");
  await expect(options.first()).toBeAttached();
  await expect(options.filter({ hasText: "new-cloud" })).toHaveCount(0);

  added = true;
  await page.getByRole("tab", { name: "История" }).click();
  await page.getByRole("tab", { name: "Чат" }).click();
  await expect(options.filter({ hasText: "new-cloud · облако" })).toHaveCount(1);

  // возвращение в окно без смены вкладки
  added = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(options.filter({ hasText: "new-cloud" })).toHaveCount(0);
});
