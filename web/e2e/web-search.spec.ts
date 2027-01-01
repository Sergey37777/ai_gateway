import { createServer, type Server, type ServerResponse } from "node:http";
import { expect, test, type APIRequestContext } from "@playwright/test";

/** Порт из `AIGW_SEARCH_URL` в playwright.config.ts. */
const SEARXNG_PORT = 8790;

async function listen(
  port: number,
  answer: (url: URL, body: string, response: ServerResponse) => void,
): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => {
      body += part.toString();
    });
    request.on("end", () => {
      answer(new URL(request.url ?? "/", "http://localhost"), body, response);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  const actual = typeof address === "object" && address !== null ? address.port : 0;
  return { server, url: `http://127.0.0.1:${String(actual)}` };
}

function stream(response: ServerResponse, content: string): void {
  const choices = [{ index: 0, delta: { content }, finish_reason: null }];
  const chunk = { id: "1", object: "chat.completion.chunk", created: 0, model: "x", choices };
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
}

async function searchAsAgent(request: APIRequestContext): Promise<string> {
  const response = await request.post("/mcp", {
    headers: { Accept: "application/json, text/event-stream" },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "search_web", arguments: { query: "новости postgresql" } },
    },
  });
  return response.text();
}

test("поиск в интернете: ответ со ссылками, источники, выключатель для агентов", async ({
  page,
}) => {
  const searched: string[] = [];
  const asked: string[] = [];
  let homeVisits = 0;
  // страница «из интернета» на адресе самой машины: шлюз не должен её открыть
  const home = await listen(0, (_url, _body, response) => {
    homeVisits += 1;
    response.end("<p>домашняя страница</p>");
  });
  const searxng = await listen(SEARXNG_PORT, (url, _body, response) => {
    searched.push(url.searchParams.get("q") ?? "");
    const results = [
      { url: `${home.url}/a`, title: "PostgreSQL 19", content: "Вышла версия 19 из описания" },
    ];
    response.end(JSON.stringify({ results, unresponsive_engines: [] }));
  });
  const model = await listen(0, (url, body, response) => {
    if (url.pathname === "/v1/models") {
      response.end(JSON.stringify({ data: [{ id: "web-model", context_length: 65536 }] }));
      return;
    }
    asked.push(body);
    stream(response, asked.length === 1 ? "postgresql 19 новости" : "Вышла версия 19 [1].");
  });
  const api = page.request;
  const added = await api.post("/api/gateways", {
    data: { name: "Поисковый", url: model.url, key: "k" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const gateway = /"id":\s*"?([^",}]+)/.exec(await added.text())?.[1] ?? "";
  const installed = await api.post(`/api/gateways/${gateway}/models`, {
    data: { model: "web-model", name: "web-model", context_length: 65536 },
  });
  expect(installed.ok(), await installed.text()).toBe(true);

  await page.goto("/#chat");
  const chat = page.getByRole("tabpanel", { name: "Чат" });
  await chat.getByLabel("Модель").selectOption("web-model");
  const toggle = chat.getByRole("checkbox", { name: "Искать в интернете" });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(chat.getByText(/провайдеру модели/)).toBeVisible();
  await chat.getByLabel("Сообщение").fill("Что нового в PostgreSQL?");
  await chat.getByLabel("Сообщение").press("Enter");

  const link = chat.getByRole("link", { name: "[1]" });
  await expect(link).toHaveAttribute("href", `${home.url}/a`);
  expect(searched).toEqual(["postgresql 19 новости"]);
  expect(asked[1]).toContain("Вышла версия 19 из описания");
  expect(homeVisits).toBe(0);
  const sources = chat.getByRole("region", { name: "Источники" });
  await expect(sources).toContainText("найдено страниц: 1, прочитано: 0");
  await expect(sources).toContainText("только описание");

  // источники и переключатель переживают перезагрузку, в новом диалоге поиск выключен
  await expect(page).toHaveURL(/#chat\/.+/);
  await expect(chat.getByText("Сохранение…")).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.reload();
  await expect(sources).toContainText("Искали: «postgresql 19 новости»");
  await expect(toggle).toBeChecked();
  await page.setViewportSize({ width: 390, height: 800 });
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(extra).toBeLessThanOrEqual(0);
  await page.goto("/#chat");
  await expect(toggle).not.toBeChecked();

  expect(await searchAsAgent(api)).toContain("закрыт для агентов");
  await page.goto("/#connect");
  await page.getByRole("button", { name: "Архив для агентов" }).click();
  const saved = page.waitForResponse(
    (r) => r.url().endsWith("/api/web/agents") && r.request().method() === "PUT",
  );
  await page.getByRole("checkbox", { name: "Поиск в интернете для агентов" }).check();
  await saved;
  expect(await searchAsAgent(api)).toContain("Вышла версия 19 из описания");
  await api.put("/api/web/agents", { data: { allowed: false } });
  for (const { server } of [home, searxng, model]) server.close();
});
