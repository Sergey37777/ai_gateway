import { expect, test } from "@playwright/test";

/** Меню — на одном месте: переход между вкладками не сдвигает и не меняет его. */
for (const size of [
  { width: 1920, height: 1000 },
  { width: 1100, height: 800 },
  { width: 900, height: 700 },
  { width: 390, height: 844 },
]) {
  test(`меню ${String(size.width)}×${String(size.height)}: на одном месте, страницы не шире окна`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/");
    const narrow = size.width < 1000;
    const toggle = page.getByRole("button", { name: /^Меню/ });
    const menu = narrow ? toggle : page.getByRole("tablist");
    const logo = page.locator(".brand");
    const tabs = page.locator(".tabs [role=tab]");
    await expect(menu).toBeVisible();
    const places = new Set<string>();
    /* oxlint-disable no-await-in-loop -- вкладки открываются по очереди */
    for (let i = 0; i < (await tabs.count()); i += 1) {
      const tab = tabs.nth(i);
      // на узком экране до любой вкладки — два нажатия
      if (narrow) await toggle.click();
      await expect(tab).toBeInViewport({ ratio: 0.99 });
      await tab.click();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      const label = (await tab.textContent()) ?? "";
      if (narrow) await expect(toggle).toContainText(label);
      const box = await menu.boundingBox();
      // ширина кнопки — по названию вкладки, место — одно
      places.add(JSON.stringify([box?.x, box?.y, box?.height, await logo.boundingBox()]));
      await page.waitForLoadState("networkidle");
      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(extra, label).toBe(0);
    }
    /* oxlint-enable no-await-in-loop */
    expect([...places]).toHaveLength(1);
  });
}

test("телефон: список вкладок закрывают Esc и нажатие мимо", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#history");
  const toggle = page.getByRole("button", { name: /^Меню/ });
  const list = page.getByRole("tablist");
  await toggle.click();
  await expect(list).toBeVisible();
  // лист — у нижнего края окна, а не под шапкой
  const box = await list.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBe(844);
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.mouse.click(200, 200);
  await expect(list).toBeHidden();
  await expect(page).toHaveURL(/#history$/);
});

test("вкладка под указателем читается: фон не заливается цветом кнопки", async ({ page }) => {
  await page.goto("/");
  const tab = page.getByRole("tab", { name: "История" });
  await tab.hover();
  await page.waitForTimeout(200);
  const background = await tab.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(background).toBe("rgba(0, 0, 0, 0)");
});
