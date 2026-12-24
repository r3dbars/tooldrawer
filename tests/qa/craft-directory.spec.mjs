import { test, expect } from "./fixture.mjs";
import { websiteApps } from "../../src/website.js";

test("@craft All tools supports job-first search, category filters and keyboard navigation", async ({ page }) => {
  await page.goto("/tools");
  const cards = page.locator("#tools a.tool");
  const visible = page.locator("#tools a.tool:not([hidden])");
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await expect(cards).toHaveCount(Object.keys(websiteApps).length);
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);
  await expect(search).toBeVisible();

  // "/" focuses job-first search from anywhere on the page.
  await cards.first().focus();
  await page.keyboard.press("/");
  await expect(search).toBeFocused();

  // Job-first search ranks matching tools first and collapses non-matches behind a disclosure.
  await search.fill("remove hiss from my voice memo");
  await expect(visible.first()).toHaveAttribute("data-tool", "clean-audio");
  await expect(visible).toHaveCount(1);
  const showOther = page.locator("[data-dir-show-all]");
  await expect(showOther).toBeVisible();
  await showOther.click();
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);

  // Escape clears search and restores curated order.
  await search.focus();
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(visible).toHaveCount(Object.keys(websiteApps).length);

  if (Object.keys(websiteApps).length < 25) {
    await expect(page.locator("#dirCats")).toHaveCount(0);
  } else {
    // Category chips filter and support roving arrow-key navigation.
    const allChip = page.locator('[data-dir-cat="all"]');
    await allChip.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator('[data-dir-cat="audio"]')).toBeFocused();
    await expect(page.locator('[data-dir-cat="audio"]')).toHaveAttribute("aria-pressed", "true");
    await page.locator('[data-dir-cat="images"]').click();
    await expect(visible).toHaveCount(await cards.evaluateAll(rows => rows.filter(row => row.dataset.category.toLowerCase() === "images").length));
    await allChip.click();
  }

  // ArrowDown from search moves directly into the grid and Enter follows the native link.
  await search.fill("remove hiss");
  await expect(visible.first()).toHaveAttribute("data-tool", "clean-audio");
  await search.press("ArrowDown");
  await expect(visible.first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/clean-audio$/);
});

test("@craft All tools keeps direct links working with JavaScript disabled", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.goto("/tools");
    await expect(page.locator("#dirControls")).toBeHidden();
    const cards = page.locator("#tools a.tool");
    await expect(cards).toHaveCount(Object.keys(websiteApps).length);
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect(page).toHaveURL(/\/voice$/);
  } finally {
    await ctx.close();
  }
});
