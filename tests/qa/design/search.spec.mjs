import { test, expect } from "../fixture.mjs";

test.describe("@design @site @mobile home catalog search", () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

  test.beforeEach(async ({ page }) => {
    await page.goto("/?classic=1#drawer");
  });

  test("Show all tools recovers from an empty search", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Search tools" });
    const links = page.locator("#liveGroup").getByRole("link");
    const query = "no-such-tool-" + "x".repeat(50);
    await expect(search).toHaveValue("");
    await expect(links).toHaveCount(6);

    await search.fill(query);
    await expect(links).toHaveCount(0);
    await expect(page.locator("#drawerEmpty")).toContainText(query);
    await expect(page.locator("#drawerStatus")).toHaveText("0 available now");
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);

    await page.getByRole("button", { name: "Show all tools" }).tap();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(page.locator("#drawerEmpty")).toBeHidden();
    await expect(links).toHaveCount(6);
  });

  test("Clear search restores all six apps and a matching card opens its tool", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Search tools" });
    const clear = page.getByRole("button", { name: "Clear search" });
    const links = page.locator("#liveGroup").getByRole("link");
    await search.fill("Real-ESRGAN");
    await expect(links).toHaveCount(1);
    await expect(links).toHaveAttribute("href", "/upscale");

    await clear.tap();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();
    await expect(clear).toBeHidden();
    await expect(links).toHaveCount(6);

    await search.fill("  UpScAlE   esrgan  ");
    await expect(links).toHaveCount(1);
    await links.tap();
    await expect(page).toHaveURL("/upscale");
    await expect(page.locator('main[data-panel="upscale"]')).toBeVisible();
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

for (const [query, id] of [["Enlarge my photo", "upscale"], ["remove background", "cutout"]]) {
  test("@site live search opens " + id + " from home and the drawer", async ({ page }) => {
    await page.goto("/#drawer");
    await page.locator("[data-search]").click();
    await page.locator("#find input").fill(query);
    await page.locator('#results a[href="/' + id + '"]').click();
    await expect(page).toHaveURL("/" + id);
    await page.goto("/voice");
    await page.locator("#toolSwitch").click();
    await page.locator("#drawerSearch").fill(query);
    await page.locator('#drawerList button[data-tool="' + id + '"]').click();
    await expect(page.getByRole("main")).toHaveAttribute("data-panel", id);
  });
}
