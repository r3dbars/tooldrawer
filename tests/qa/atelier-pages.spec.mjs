import { test, expect } from "./fixture.mjs";

const pages = ["/support", "/support#privacy", "/support#terms"];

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
      await expect(name).toHaveText("ToolDrawer");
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

test("@site @mobile @atelier help links reach the policies and diagnostics at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/support");
  const links = page.getByRole("navigation", { name: "Primary" }).getByRole("link");
  await expect(links).toHaveText(["Help", "Privacy", "Terms"]);
  for (const [i, id] of ["help", "privacy", "terms"].entries()) {
    await links.nth(i).click();
    await expect(page.locator(`#${id}`)).toBeInViewport();
  }
  await page.goto("/support#usage");
  await expect(page.locator("#basic-choice")).toBeVisible();
  await expect(page.locator("#usage-choice")).toBeVisible();
  await page.goto("/support#downloads");
  await expect(page.locator("#downloads")).toBeInViewport();
  await expect(page.getByRole("link", { name: "Model sources and licenses" })).toBeVisible();
  await page.locator("details.topic").evaluateAll(all => all.forEach(topic => topic.open = true));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
