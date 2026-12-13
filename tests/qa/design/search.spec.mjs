import { test, expect } from "../fixture.mjs";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

test.describe("@design @site @mobile home catalog search", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await page.goto("/#drawer");
  });

  test("Show all tools recovers from an empty search and resets the category", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Search tools" });
    const links = page.locator("#liveGroup").getByRole("link");
    const query = "no-such-tool-" + "x".repeat(50);
    await expect(search).toHaveValue("");
    await expect(links).toHaveCount(TOOL_REGISTRY.length);

    await page.getByRole("button", { name: "Audio", exact: true }).tap();
    await search.fill(query);
    await expect(links).toHaveCount(0);
    await expect(page.locator("#soonGroup")).toBeHidden();
    await expect(page.locator("#drawerEmpty")).toContainText(query);
    await expect(page.locator("#drawerStatus")).toHaveText("0 available now");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);

    await page.getByRole("button", { name: "Show all tools" }).tap();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(page.getByRole("button", { name: "All tools", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#drawerEmpty")).toBeHidden();
    await expect(links).toHaveCount(TOOL_REGISTRY.length);
  });

  test("Clear search keeps the category and a matching card opens its tool", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Search tools" });
    const clear = page.getByRole("button", { name: "Clear search" });
    const images = page.getByRole("button", { name: "Images", exact: true });
    const links = page.locator("#liveGroup").getByRole("link");
    await search.fill("Tesseract");
    await expect(links).toHaveCount(TOOL_REGISTRY.filter(t => t.model === "Tesseract").length);
    await images.tap();
    await expect(links).toHaveCount(1);
    await expect(links).toHaveAttribute("href", "/extract");

    await clear.tap();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(clear).toBeHidden();
    await expect(images).toHaveAttribute("aria-pressed", "true");
    await expect(links).toHaveCount(TOOL_REGISTRY.filter(tool => tool.category === "images").length);

    await search.fill("  ExTrAcT   tesseract  ");
    await expect(links).toHaveCount(1);
    await links.tap();
    await expect(page).toHaveURL("/extract");
    await expect(page.locator('main[data-panel="extract"]')).toBeVisible();
  });

  test("the phone search key opens a single live model match", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Search tools" });
    await search.fill("moonshine");
    await expect(page.locator("#liveGroup").getByRole("link")).toHaveAttribute("href", "/transcribe");
    await search.press("Enter");
    await expect(page).toHaveURL("/transcribe");
    await expect(page.locator('main[data-panel="transcribe"]')).toBeVisible();
  });
});

for (const [query, id] of [["Enlarge my photo", "upscale"], ["Group these notes by topic", "cluster"]]) {
  test("@site live search opens " + id + " from home and the drawer", async ({ page }) => {
    await page.goto("/#drawer");
    await page.locator("#toolSearch").fill(query);
    await expect(page.locator("#soonGroup")).toBeHidden();
    await page.locator('#liveGroup a[data-tool="' + id + '"]').click();
    await expect(page).toHaveURL("/" + id);
    await page.goto("/voice");
    await page.locator("#toolSwitch").click();
    await page.locator("#drawerSearch").fill(query);
    await page.locator('#drawerList button[data-tool="' + id + '"]').click();
    await expect(page.getByRole("main")).toHaveAttribute("data-panel", id);
  });
}
