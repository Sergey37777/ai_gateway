import { expect, test } from "@playwright/test";

const GIB = 1024 ** 3;

test("модели: каталог под объём видеопамяти, форма установки, отказ сервера", async ({ page }) => {
  // каталог подменён (e2e не ходит в интернет), шлюз и база настоящие
  await page.route("**/api/catalog?**", (route) =>
    route.fulfill({
      json: {
        data: ["Small", "Huge"].map((name) => ({
          source: `hf.co/u/${name}-GGUF`,
          title: `u/${name}-GGUF`,
          downloads: 5_000_000,
          likes: 10,
          context_length: 131072,
          gated: false,
        })),
      },
    }),
  );
  await page.route("**/api/catalog/model?**", (route) => {
    const source = new URL(route.request().url()).searchParams.get("source") ?? "";
    const size = (source.includes("Huge") ? 80 : 5) * GIB;
    return route.fulfill({
      json: {
        source,
        context_length: 131072,
        vision: true,
        sharded: false,
        variants: [{ source: `${source}:Q4_K_M`, tag: "Q4_K_M", size, base_bytes: size + GIB }],
        context: [
          { tokens: 32768, bytes: 2 * GIB },
          { tokens: 131072, bytes: 6 * GIB },
        ],
      },
    });
  });
  await page.goto("/#models");
  await page.getByRole("radio", { name: "Каталог" }).check();
  await expect(page.getByText("Поместится")).toBeVisible();
  await expect(page.getByText("Huge")).toHaveCount(0);
  await page.getByRole("button", { name: "Выбрать Small-GGUF" }).click();
  await page.getByLabel("Имя в шлюзе").fill("e2e-model");
  // до настоящей Ollama запрос не доходит: проверяется тело и показ отказа
  await page.route("**/api/models", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body: unknown = route.request().postDataJSON();
    expect(body).toEqual({
      source: "hf.co/u/Small-GGUF:Q4_K_M",
      name: "e2e-model",
      context_length: 32768,
    });
    return route.fulfill({ status: 409, json: { error: { message: "Имя занято", code: "x" } } });
  });
  await page.getByRole("button", { name: /^Установить/ }).click();
  await expect(page.getByRole("alert")).toContainText("Имя занято");
});
