import { test, expect } from "./fixture.mjs";

// Keyboard travel on /tools: "/" or Ctrl+K reaches search, Down enters the
// visible tools, Escape returns to search and then clears it.

test("@craft /tools search narrows and keyboard moves between search and tools", async ({ page }) => {
  await page.goto("/tools");
  const search = page.getByRole("searchbox");
  const cards = page.locator("#tools a.tool:visible");
  const all = await cards.count();
  expect(all).toBeGreaterThan(1);

  await page.locator("body").press("/");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.keyboard.type("remove background");
  await expect(cards.first()).toBeVisible();
  const narrowed = await cards.count();
  expect(narrowed).toBeLessThan(all);
  await expect(page.locator('#tools a.tool[href="/cutout"]')).toBeVisible();

  await page.keyboard.press("ArrowDown");
  await expect(cards.first()).toBeFocused();
  if (narrowed > 1) {
    await page.keyboard.press("ArrowRight");
    await expect(cards.nth(1)).toBeFocused();
    await page.keyboard.press("Home");
    await expect(cards.first()).toBeFocused();
  }

  await page.keyboard.press("Escape");
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("remove background");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(cards).toHaveCount(all);

  await page.keyboard.press("ArrowDown");
  await expect(cards.first()).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(search).toBeFocused();

  await search.fill("nothinghere123");
  await expect(cards).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await expect(search).toBeFocused();
  await expect(page).toHaveURL("/tools");
});
