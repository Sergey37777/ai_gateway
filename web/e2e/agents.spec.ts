import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/** Вызов инструмента так же, как это делает агент: JSON-RPC на `/mcp`. */
async function callTool(request: APIRequestContext, name: string, args: object): Promise<string> {
  const response = await request.post("/mcp", {
    headers: { Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(response.status()).toBe(200);
  return response.text();
}

const accessSaved = (page: Page) =>
  page.waitForResponse(
    (r) => r.url().endsWith("/api/agents/materials") && r.request().method() === "PUT",
  );

test("архив для агентов: закрыт, открывается отметкой, закрывается на документе", async ({
  page,
}) => {
  const title = `Договорённости ${String(Date.now())}`;
  const created = await page.request.post("/api/documents", {
    data: { title, filename: "a.md", format: "markdown", text: "Коды живут 7 минут." },
  });
  const id = /"id":\s*"([^"]+)"/.exec(await created.text())?.[1] ?? "";
  const read = () => callTool(page.request, "read_material", { id: `document:${id}` });
  expect(await read()).toContain("не открыт агентам");

  await page.goto("/#connect");
  await page.getByRole("radio", { name: "Архив для агентов" }).check();
  await page.getByLabel("Название").fill(title);
  const opened = accessSaved(page);
  await page.getByRole("checkbox", { name: title }).check();
  await opened;
  expect(await read()).toContain("7 минут");
  const { origin } = new URL(page.url());
  await expect(page.locator(".connect-config")).toContainText(`${origin}/mcp`);

  await page.goto(`/#documents/${id}`);
  await page.getByRole("button", { name: "Действия с документом" }).click();
  const toggle = page.getByRole("checkbox", { name: "Доступно агентам" });
  await expect(toggle).toBeChecked();
  const saved = accessSaved(page);
  await toggle.uncheck();
  await saved;
  expect(await read()).toContain("не открыт агентам");
  await page.request.delete(`/api/documents/${id}`);
});

test("страница помещается на экран телефона", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/#connect");
  await page.getByRole("radio", { name: "Архив для агентов" }).check();
  await expect(page.getByRole("heading", { name: "Если не работает" })).toBeVisible();
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(0);
});
