import { expect, test } from "@playwright/test";
import { goto, registerViaUi, uniqueEmail } from "./helpers";

test("build a tier list by dragging, publish it, and another person sees it read-only", async ({ browser, page }) => {
  await registerViaUi(page, uniqueEmail("tiers"));
  const title = `Мои фильмы ${Date.now()}`;

  // Create from the profile; the editor opens.
  await goto(page, "/profile?tab=tierlists");
  // The page loads its sections after hydration: click until the dialog really opens.
  await expect(async () => {
    await page.getByRole("button", { name: "Новый тир-лист" }).click();
    await expect(page.getByRole("dialog")).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await page.getByLabel("Название").fill(title);
  await page.getByRole("button", { name: "Создать" }).click();
  await expect(page.getByRole("heading", { name: "Редактор тир-листа" })).toBeVisible();
  await expect(page.getByLabel("Название уровня 1")).toHaveValue("S");

  // Add a title from the catalogue: it lands in the pool.
  await page.getByRole("searchbox", { name: "Поиск по каталогу" }).fill("Матрица");
  await page.getByRole("button", { name: /^Матрица/ }).first().click();
  const pool = page.getByLabel("Тайтлы без уровня");
  await expect(pool.getByRole("button", { name: /переместить/ })).toHaveCount(1);

  // Drag it onto the first row.
  const row = page.getByLabel("Тайтлы уровня S");
  await pool.getByRole("button", { name: /переместить/ }).dragTo(row);
  await expect(row.getByRole("button", { name: /переместить/ })).toHaveCount(1);
  await expect(page.getByText("Есть несохранённые изменения")).toBeVisible();

  // Save, reload: the placement is stored.
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Есть несохранённые изменения")).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel("Тайтлы уровня S").getByRole("button", { name: /переместить/ })).toHaveCount(1);

  // The same move works from the keyboard-friendly menu.
  await page.getByLabel("Тайтлы уровня S").getByRole("button", { name: /переместить/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "B", exact: true }).click();
  await expect(page.getByLabel("Тайтлы уровня B").getByRole("button", { name: /переместить/ })).toHaveCount(1);
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Есть несохранённые изменения")).toHaveCount(0);

  // A draft is invisible to others; published, it is open.
  const url = new URL(page.url()).pathname;
  const other = await (await browser.newContext({ baseURL: "http://localhost:3000" })).newPage();
  await registerViaUi(other, uniqueEmail("viewer"));
  await goto(other, url);
  await expect(other.getByRole("heading", { name: "Тир-лист не найден" })).toBeVisible();

  await page.getByRole("button", { name: "Опубликовать" }).click();
  await expect(page.getByText("Опубликован", { exact: true }).first()).toBeVisible();

  await goto(other, url);
  await expect(other.getByRole("heading", { level: 1, name: title })).toBeVisible();
  await expect(other.getByLabel("Тайтлы уровня B").getByLabel(/Фильм|Матрица/)).toHaveCount(1);
  await expect(other.getByRole("button", { name: "Сохранить" })).toHaveCount(0);
  await expect(other.getByRole("button", { name: "Пожаловаться" })).toBeVisible();
  await other.context().close();

  // The owner deletes it.
  await page.getByRole("button", { name: "Удалить", exact: true }).click();
  await page.getByRole("button", { name: "Да, удалить" }).click();
  await expect(page).toHaveURL(/\/profile$/);
});
