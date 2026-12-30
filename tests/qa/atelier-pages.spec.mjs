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
      const name = home.locator("svg.td-wordmark");
      await expect(name).toHaveCount(1);
      await expect(name).toBeVisible();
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
  const links = page.locator("footer").getByRole("link");
  await expect(links).toHaveText(["Home", "All tools", "Help", "Privacy", "Terms"]);
  // The sound key joins the row after the page has loaded.
  await expect(page.locator(".foot .td-sound")).toBeVisible();
  const lines = await page.locator(".foot-links > *").evaluateAll(all => all.map(item => {
    const range = document.createRange();
    range.selectNodeContents(item);
    const box = item.getBoundingClientRect();
    return { rows: item.matches("a") ? range.getClientRects().length : 1, left: box.left, right: box.right };
  }));
  expect(lines.map(line => line.rows), "no word breaks").toEqual(lines.map(() => 1));
  lines.slice(1).forEach((line, i) => expect(line.left).toBeGreaterThanOrEqual(lines[i].right));
  expect(lines.at(-1).right).toBeLessThanOrEqual(320);
  for (const [i, id] of ["help", "privacy", "terms"].entries()) {
    await links.nth(i + 2).click();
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
