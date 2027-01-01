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

/** Слово, которого нет в других материалах: поиск находит только эту страницу. */
const unique = () => `zqx${String(Date.now())}`;

async function save(page: Page, title: string, code: string): Promise<void> {
  const answer = await callTool(page.request, "save_solution", {
    title,
    problem: `Сборка падает с ошибкой ${code}`,
    solution: "Задать переменную `DOCKER_CONFIG`.",
    author: "Claude Opus 5.6, Claude Code",
  });
  expect(answer).toContain("ждёт подтверждения");
}

test("решение агента: предложение, принятие, поиск, дополнение, возврат версии", async ({
  page,
}) => {
  const code = unique();
  const title = `Docker ${code}`;
  await save(page, title, code);
  const find = () => callTool(page.request, "search_knowledge", { query: code });
  expect(await find()).not.toContain(title);

  await page.goto("/");
  await page.getByRole("tab", { name: /^База знаний \(\d+\)$/ }).click();
  await page
    .getByRole("list", { name: "Ждут подтверждения" })
    .getByRole("link", { name: title })
    .click();
  await expect(page.getByText(/по словам агента/)).toBeVisible();
  await page.getByRole("button", { name: "Исправить" }).click();
  await page.getByRole("textbox", { name: /^Как проверить/ }).fill("docker pull проходит");
  await page.getByRole("button", { name: "Принять" }).click();
  await expect(page.getByRole("button", { name: "Изменить" })).toBeVisible();
  await expect(page.getByText("docker pull проходит")).toBeVisible();
  const id = page.url().split("#knowledge/")[1] ?? "";

  // индексация идёт в фоне раз в полминуты
  await page.getByRole("tab", { name: "Поиск" }).click();
  await page.getByRole("searchbox", { name: "Что найти" }).fill(code);
  await page.getByRole("radio", { name: "Решения" }).check();
  const found = page.locator(`a[href="#knowledge/${id}"]`);
  await expect(async () => {
    await page.getByRole("button", { name: "Найти" }).click();
    await expect(found.first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 90_000 });
  expect(await find()).toContain(`solution:${id}`);

  const revision = /revision: (\d+)/.exec(
    await callTool(page.request, "read_solution", { id: `solution:${id}` }),
  )?.[1];
  expect(revision).toBe("1");
  await callTool(page.request, "update_solution", {
    id: `solution:${id}`,
    revision: 1,
    reason: "нашлась причина",
    cause: "хранилище wincred",
  });
  await found.first().click();
  await page
    .getByRole("list", { name: "Ждут подтверждения" })
    .getByRole("link", { name: title })
    .click();
  const changes = page.getByRole("region", { name: "Изменения" });
  await expect(changes.locator("ins")).toHaveText("хранилище wincred");
  await page.getByRole("button", { name: "Принять" }).click();
  await expect(page.getByText("Версия 2")).toBeVisible();

  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Показать версию 1" }).click();
  await page.getByRole("button", { name: "Вернуть версию 1" }).click();
  await expect(page.getByText("Версия 3")).toBeVisible();
  await expect(page.getByText("хранилище wincred")).toBeHidden();

  await page.getByRole("button", { name: "Действия со страницей" }).click();
  await page.getByRole("button", { name: "Удалить" }).click();
  await expect(page).toHaveURL(/#knowledge$/);
  expect(await callTool(page.request, "read_solution", { id: `solution:${id}` })).toContain(
    "не найдена",
  );
});

test("база знаний помещается на экран телефона", async ({ page }) => {
  const code = unique();
  const title = `Длинное название решения, которое не помещается в строку ${code}`;
  await save(page, title, `${code}${"x".repeat(120)}`);
  await page.setViewportSize({ width: 390, height: 800 });
  const fits = async () => {
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra).toBe(0);
  };
  await page.goto("/#knowledge");
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByRole("button", { name: "Отклонить" })).toBeVisible();
  await fits();
  // открытое — вместо списка, обратно — ссылкой
  await expect(page.getByRole("link", { name: title })).toBeHidden();
  await page.getByRole("link", { name: "← К списку" }).click();
  await page.getByRole("link", { name: title }).click();
  await page.getByRole("button", { name: "Исправить" }).click();
  await fits();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Отклонить" }).click();
  await expect(page.getByRole("link", { name: title })).toBeHidden();
});
