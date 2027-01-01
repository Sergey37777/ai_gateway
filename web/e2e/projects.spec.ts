import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { expect, test, type APIResponse, type Page } from "@playwright/test";

const HELLO_WAV = fileURLToPath(new URL("../../tests/fixtures/hello.wav", import.meta.url));

/** Ничего не шире экрана: страница не прокручивается вбок. */
async function expectNoOverflow(page: Page) {
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra).toBe(0);
}

/** Выбор проекта на открытой вкладке: скрытые вкладки тоже в DOM. */
const ownProject = (page: Page) => page.getByRole("combobox", { name: "Проект", exact: true });

const projectMenu = (page: Page) =>
  page.getByRole("button", { name: "Действия с проектом" }).click();
const addMenu = (page: Page) => page.getByRole("button", { name: "Добавить в проект" }).click();
const part = (page: Page, name: RegExp) => page.getByRole("radio", { name }).check();

async function idOf(response: APIResponse) {
  return /"id":\s*"([^"]+)"/.exec(await response.text())?.[1] ?? "";
}

async function addDocument(page: Page, title: string, text: string) {
  return idOf(
    await page.request.post("/api/documents", {
      data: { title, filename: "a.md", format: "markdown", text },
    }),
  );
}

test("материалы проекта: запись, документ, поиск, удаление проекта", async ({ page }) => {
  const stamp = String(Date.now());
  const name = `Сайт ${stamp}`;
  const inside = await addDocument(page, `План ${stamp}`, "Запуск в марте.");
  // та же речь вне проекта: поиск по проекту её не покажет (записи индексируются сразу)
  const outside = await idOf(
    await page.request.post("/api/transcriptions", {
      multipart: {
        file: { name: "чужая.wav", mimeType: "audio/wav", buffer: readFileSync(HELLO_WAV) },
        model: "whisper-tiny",
      },
    }),
  );

  await page.goto("/#projects");
  await page.getByLabel("Название нового проекта").fill(name);
  await page.getByRole("button", { name: "Создать" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await projectMenu(page);
  await page.getByRole("button", { name: "Настроить" }).click();
  await page.getByLabel("Имена и термины").fill("Анна Ким, Фигма");
  await page.getByLabel("Указания для модели").fill("Отвечай как заказчику.");
  await page.getByRole("button", { name: "Сохранить" }).click();
  // форма закрылась — сохранено; сам текст виден и в её поле
  await expect(page.getByLabel("Имена и термины")).toHaveCount(0);
  await page.getByText("Термины, указания и модель").click();
  await expect(page.getByText("Анна Ким, Фигма")).toBeVisible();

  // старый документ — отметкой из архива
  await addMenu(page);
  await page.getByRole("button", { name: "Из архива" }).click();
  await page.getByLabel("Название", { exact: true }).fill(`План ${stamp}`);
  await page.getByRole("checkbox", { name: `План ${stamp}` }).check();
  await page.getByRole("button", { name: "Добавить выбранные (1)" }).click();
  const list = page.getByRole("list", { name: "Материалы проекта" });
  await expect(list.getByRole("link", { name: `План ${stamp}` })).toBeVisible();

  // новая запись — сразу в проект, его термины — в подсказке
  await addMenu(page);
  await page.getByRole("button", { name: "Новая запись" }).click();
  await expect(ownProject(page)).toHaveValue(/.+/);
  await expect(page.getByText("Из проекта добавится: Анна Ким, Фигма")).toBeVisible();
  const sent = page.waitForRequest(
    (r) => r.url().endsWith("/api/transcriptions") && r.method() === "POST",
  );
  await page.getByLabel("Аудио или видео файл").setInputFiles(HELLO_WAV);
  await sent;
  await expect(page.locator(".transcript-sheet .segments")).toBeVisible({ timeout: 120_000 });
  const recorded = page.url().split("#history/")[1] ?? "";
  await page.getByRole("button", { name: "Действия с записью" }).click();
  await expect(ownProject(page)).toHaveValue(/.+/);

  // поиск на странице проекта не видит чужого
  await page.getByRole("tab", { name: "Проекты" }).click();
  await page.getByRole("link", { name }).click();
  await part(page, /^Материалы/);
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await part(page, /^Поиск/);
  const search = page.getByRole("region", { name: "Поиск по проекту" });
  await search.getByRole("searchbox", { name: "Что найти" }).fill("hello");
  await expect(async () => {
    await search.getByRole("button", { name: "Найти" }).click();
    await expect(search.locator(`a[href^="#history/${recorded}"]`)).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 90_000 });
  await expect(search.locator(`a[href^="#history/${outside}"]`)).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 800 });
  await expectNoOverflow(page);
  await projectMenu(page);
  await page.getByRole("button", { name: "Настроить" }).click();
  await expectNoOverflow(page);
  await page.getByRole("button", { name: "Отмена" }).click();
  await page.setViewportSize({ width: 1280, height: 720 });

  // на вкладке «Поиск» область выбирают
  await page.getByRole("tab", { name: "Поиск" }).click();
  const tab = page.getByRole("tabpanel", { name: "Поиск" });
  await tab.getByRole("searchbox", { name: "Что найти" }).fill("hello");
  await tab.getByRole("button", { name: "Найти" }).click();
  await expect(tab.locator(`a[href^="#history/${outside}"]`)).toBeVisible();
  await ownProject(page).selectOption(name);
  await expect(tab.locator(`a[href^="#history/${outside}"]`)).toHaveCount(0);
  await expect(tab.locator(`a[href^="#history/${recorded}"]`)).toBeVisible();

  // проект удаляют — документ остаётся
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("tab", { name: "Проекты" }).click();
  await page.getByRole("link", { name }).click();
  await projectMenu(page);
  await page.getByRole("button", { name: "Удалить проект" }).click();
  await expect(page.getByLabel("Название нового проекта")).toBeVisible();
  await expect(page.getByRole("link", { name })).toHaveCount(0);
  expect((await page.request.get(`/api/documents/${inside}`)).status()).toBe(200);
  await page.request.delete(`/api/documents/${inside}`);
  await page.request.delete(`/api/transcriptions/${outside}`);
});
