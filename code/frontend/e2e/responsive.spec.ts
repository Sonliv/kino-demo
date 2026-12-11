import { expect, test } from "@playwright/test";
import { goto, registerViaUi, searchAndOpen } from "./helpers";

test("pages fit a phone screen without horizontal scrolling", async ({ page }) => {
  const hasHorizontalOverflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

  await goto(page, "/login");
  expect(await hasHorizontalOverflow()).toBe(false);

  await registerViaUi(page);
  expect(await hasHorizontalOverflow()).toBe(false);

  await searchAndOpen(page, "Анора", /Анора/);
  await expect(page.getByRole("button", { name: "Отметить", exact: true })).toBeVisible();
  expect(await hasHorizontalOverflow()).toBe(false);

  // An old link to "Моя полка" opens the list that holds it now.
  await goto(page, "/profile?tab=shelf&list=rated");
  await expect(page).toHaveURL(/\/profile\?tab=ratings$/);
  await expect(page.getByRole("tab", { name: "Оценки" })).toBeInViewport();
  expect(await hasHorizontalOverflow()).toBe(false);
});

test("the new windows fit a 320 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await registerViaUi(page);
  const tabs = page.getByRole("tablist", { name: "Что в ленте" }).getByRole("tab");
  await expect(tabs).toHaveCount(3);
  expect(await tabs.evaluateAll((buttons) => buttons.every((button) => {
    const range = document.createRange();
    range.selectNodeContents(button);
    const text = range.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    return text.left >= box.left && text.right <= box.right;
  }))).toBe(true);
  await searchAndOpen(page, "Анора", /Анора/);
  for (const button of ["В папку", "Поделиться", "Оставить отзыв"]) {
    await page.getByRole("button", { name: button, exact: button !== "Оставить отзыв" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth > element.clientWidth + 1), button).toBe(false);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
});

test("user cards keep the name readable on a 320 px phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await registerViaUi(page);
  await goto(page, "/users");
  await expect(page.getByRole("heading", { name: "Пользователи" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
});

test("wide screens get a wider page column, 4K scales the whole UI", async ({ page }) => {
  const layout = () =>
    page.evaluate(() => ({
      main: Math.round(document.querySelector("main")!.getBoundingClientRect().width),
      rootFont: getComputedStyle(document.documentElement).fontSize,
    }));

  await page.setViewportSize({ width: 1280, height: 800 });
  await registerViaUi(page);
  await goto(page, "/");
  expect(await layout()).toEqual({ main: 1272, rootFont: "16px" });

  await page.setViewportSize({ width: 1920, height: 1080 });
  expect(await layout()).toEqual({ main: 1680, rootFont: "16px" });

  await page.setViewportSize({ width: 3840, height: 2160 });
  expect(await layout()).toEqual({ main: 2520, rootFont: "24px" });
});
