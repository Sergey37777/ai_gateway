import { expect, test } from "@playwright/test";

/** Меню — на одном месте: переход между вкладками не сдвигает и не меняет его. */
for (const size of [
  { width: 1920, height: 1000 },
  { width: 1100, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`меню ${String(size.width)}×${String(size.height)}: не прыгает между вкладками`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/");
    const menu = page.getByRole("tablist").first();
    const logo = page.locator(".brand");
    const tabs = menu.getByRole("tab");
    await expect(tabs.first()).toBeVisible();
    const places = new Set<string>();
    /* oxlint-disable no-await-in-loop -- вкладки открываются по очереди */
    for (let i = 0; i < (await tabs.count()); i += 1) {
      const tab = tabs.nth(i);
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      await expect(tab).toBeInViewport({ ratio: 0.99 });
      places.add(JSON.stringify([await menu.boundingBox(), await logo.boundingBox()]));
    }
    /* oxlint-enable no-await-in-loop */
    expect([...places]).toHaveLength(1);
  });
}

test("вкладка под указателем читается: фон не заливается цветом кнопки", async ({ page }) => {
  await page.goto("/");
  const tab = page.getByRole("tab", { name: "История" });
  await tab.hover();
  await page.waitForTimeout(200);
  const background = await tab.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(background).toBe("rgba(0, 0, 0, 0)");
});
