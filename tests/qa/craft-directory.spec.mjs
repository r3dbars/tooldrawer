import { test, expect } from "./fixture.mjs";
import { websiteApps } from "../../src/website.js";

test("@craft All tools has direct links for every tool and no search shortcuts", async ({ page }) => {
  await page.goto("/tools");
  await expect(page.locator("input, #tool-data, .filters")).toHaveCount(0);
  const cards = page.locator("#tools a.tool");
  await expect(cards).toHaveCount(Object.keys(websiteApps).length);
  await cards.first().focus();
  await page.keyboard.press("/");
  await expect(cards.first()).toBeFocused();
  for (const [index, id] of Object.keys(websiteApps).entries()) {
    if (index) await page.keyboard.press("Tab");
    await expect(cards.nth(index)).toBeFocused();
    await expect(cards.nth(index)).toHaveAttribute("href", "/" + id);
  }
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/reframe-video$/);
});
