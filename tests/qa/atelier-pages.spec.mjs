import { test, expect } from "./fixture.mjs";

const pages = ["/docs", "/support", "/terms", "/privacy", "/pro", "/tools"];

test.use({ viewport: { width: 360, height: 760 }, hasTouch: true });

for (const scheme of ["light", "dark"]) {
  for (const path of pages) {
    test(`@site @mobile @atelier ${path} keeps the drawer wordmark home link in ${scheme} at 360px`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      const response = await page.goto(path);
      expect(response.ok()).toBe(true);
      await page.evaluate(() => document.fonts.ready);

      const home = page.locator('a[aria-label="ToolDrawer home"]');
      await expect(home).toHaveCount(1);
      await expect(home).toBeVisible();
      expect(await home.evaluate(a => new URL(a.href).pathname)).toBe("/");
      const name = home.locator(".atelier-name");
      await expect(name).toHaveCount(1);
      await expect(name).toBeVisible();
      await expect(name).toHaveText("oolDrawer");
      await expect(name.locator("> svg")).toBeVisible();
      const box = await name.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);

      expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(scheme === "dark");
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(361);
      await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(361);
    });
  }
}
