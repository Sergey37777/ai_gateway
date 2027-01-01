import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";

const KEY = "e2e-gateway-key-9f3c";

/** Настоящий HTTP-сервер вместо стороннего шлюза: список моделей и ответ потоком. */
async function startGateway(): Promise<{ server: Server; url: string; asked: string[] }> {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${KEY}`) {
      response.writeHead(401).end("{}");
      return;
    }
    if (request.url === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "vendor/smart", context_length: 65536 }] }));
      return;
    }
    let body = "";
    request.on("data", (part: Buffer) => {
      body += part.toString();
    });
    request.on("end", () => {
      asked.push(body);
      if (!body.includes('"stream":true')) {
        const message = { role: "assistant", content: "ок" };
        response.end(JSON.stringify({ model: "vendor/smart", choices: [{ index: 0, message }] }));
        return;
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const choices = [{ index: 0, delta: { content: "Привет от шлюза" }, finish_reason: null }];
      response.end(
        `data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "x", choices })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { server, url: `http://127.0.0.1:${String(port)}`, asked };
}

test("сторонний шлюз: подключение, модель, проверка, чат, удаление", async ({ page }) => {
  const gateway = await startGateway();
  page.on("dialog", (dialog) => void dialog.accept());
  await page.route("**/api/catalog?**", (route) => route.fulfill({ json: { data: [] } }));
  await page.goto("/#models");
  await page.getByRole("radio", { name: "Облако и шлюзы" }).check();
  await page.getByRole("button", { name: "Добавить шлюз" }).click();
  await page.getByLabel("Название").fill("Пробный");
  await page.getByLabel("Ссылка").fill(gateway.url);
  await page.getByLabel("Ключ", { exact: true }).fill("wrong-key");
  await page.getByRole("button", { name: "Подключить" }).last().click();
  await expect(page.getByText("Шлюз «Пробный» не принял ключ")).toBeVisible();
  await page.getByLabel("Ключ", { exact: true }).fill(KEY);
  await page.getByRole("button", { name: "Подключить" }).last().click();

  const card = page.getByRole("region", { name: "Шлюз Пробный" });
  await expect(card).toContainText(`${gateway.url}/v1`);
  await card.getByRole("button", { name: "Добавить модель" }).click();
  await expect(card.getByText("Моделей у шлюза: 1.")).toBeVisible();
  await card.getByLabel("Модель", { exact: true }).fill("vendor/smart");
  await expect(card.getByLabel("Окно, токенов")).toHaveValue("65536");
  await card.getByRole("button", { name: "Добавить", exact: true }).click();
  expect(gateway.asked).toHaveLength(0);
  await card.getByRole("button", { name: "Проверить smart" }).click();
  await expect(card.getByText(/Отвечает.*«ок»/)).toBeVisible();
  expect(gateway.asked).toHaveLength(1);

  await page.setViewportSize({ width: 390, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBe(0);
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole("tab", { name: "Чат" }).click();
  const chat = page.getByRole("tabpanel", { name: "Чат" });
  const model = chat.getByLabel("Модель", { exact: true });
  await expect(model.locator("option", { hasText: "smart · Пробный" })).toHaveCount(1);
  await model.selectOption("smart");
  await chat.getByLabel("Сообщение").fill("Привет");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Привет от шлюза")).toBeVisible();
  expect(gateway.asked.at(-1)).toContain('"model":"vendor/smart"');

  const state = await (await page.request.get("/api/gateways")).text();
  expect(state).not.toContain(KEY);
  await page.getByRole("tab", { name: "Модели" }).click();
  await page.getByRole("radio", { name: "Облако и шлюзы" }).check();
  await card.getByRole("button", { name: "Убрать шлюз Пробный" }).click();
  await expect(card).toHaveCount(0);
  const config = await (await page.request.get("/ui/config")).text();
  expect(config).not.toContain("smart");
  gateway.server.close();
});
