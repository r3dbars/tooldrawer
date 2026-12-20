import { SEARCH_PATHS } from "../../src/search-paths.js";
import { test, expect } from "./fixture.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

for (const [path, [id]] of Object.entries(SEARCH_PATHS)) {
  test(`@site @search-pages ${path} opens the ${id} panel on a phone`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(path + "?via=hn");
    const panel = page.locator("main:visible");
    await expect(panel).toHaveAttribute("data-panel", id);
    await expect(panel.getByRole("button").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    expect(errors).toEqual([]);
  });
}
