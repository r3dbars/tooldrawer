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

const helpPages = { "/docs": "/docs", "/support": null, "/terms": "/terms", "/privacy": "/privacy", "/pro": null };
const navOrder = ["/", "/voice", "/transcribe", "/tools", "/docs", "/privacy", "/terms"];
const mobileNav = [
  ["/voice", "Text to Speech"],
  ["/transcribe", "Speech to Text"],
  ["/tools", "All tools"],
  ["/docs", "Docs"],
];

for (const [path, current] of Object.entries(helpPages)) {
  test(`@site @mobile @atelier ${path} shows the help nav with All tools and keeps Pro in the footer at 360px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const response = await page.goto(path);
    expect(response.ok()).toBe(true);
    await page.evaluate(() => document.fonts.ready);

    const nav = page.locator('header nav[aria-label="Primary"]');
    await expect(nav).toHaveCount(1);
    const links = nav.locator("a");
    expect(await links.evaluateAll(as => as.map(a => new URL(a.href).pathname))).toEqual(navOrder);
    await expect(nav.locator('a[href="/pro"]')).toHaveCount(0);
    await expect(nav).not.toContainText("Pro");
    await expect(nav).not.toContainText("Transcribe");

    const visible = await links.evaluateAll(as =>
      as.filter(a => a.getClientRects().length && getComputedStyle(a).visibility !== "hidden")
        .map(a => [new URL(a.href).pathname, a.textContent.trim()])
    );
    expect(visible).toEqual(mobileNav);
    for (const [href] of mobileNav) {
      const link = nav.locator(`a[href="${href}"]`);
      await expect(link).toBeVisible();
      const box = await link.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
    await expect(nav.locator('a[href="/"]')).toBeHidden();
    await expect(nav.locator('a[href="/privacy"]')).toBeHidden();
    await expect(nav.locator('a[href="/terms"]')).toBeHidden();

    const currentLinks = nav.locator("a[aria-current=page]");
    if (current) {
      await expect(currentLinks).toHaveCount(1);
      expect(await currentLinks.evaluate(a => new URL(a.href).pathname)).toBe(current);
    } else {
      await expect(currentLinks).toHaveCount(0);
    }

    const footer = page.locator("footer");
    const pro = footer.locator('a[href="/pro"]');
    await expect(pro).toHaveCount(1);
    await expect(pro).toHaveText("Pro");
    await pro.scrollIntoViewIfNeeded();
    await expect(pro).toBeVisible();
    await expect(page.locator('a[href="/pro"]')).toHaveCount(1);
    for (const href of ["/privacy", "/terms", "/"]) {
      await expect(footer.locator(`a[href="${href}"]`)).toHaveCount(1);
    }
  });
}

test("@site @mobile @atelier /tools labels transcription Speech to Text and keeps Pro out of the header at 360px", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const response = await page.goto("/tools");
  expect(response.ok()).toBe(true);

  const nav = page.locator('header nav[aria-label="Primary"]');
  await expect(nav).toHaveCount(1);
  await expect(nav.locator('a[href="/pro"]')).toHaveCount(0);
  await expect(nav).not.toContainText("Pro");

  const card = page.locator('#tools a.tool[href="/transcribe"]');
  await expect(card).toHaveCount(1);
  await expect(card.locator("h2")).toHaveText("Speech to Text");
  await expect(page.locator("#tools h2", { hasText: /^Transcribe$/ })).toHaveCount(0);
  await expect(page.locator('#tools a.tool[href="/voice"] h2')).toHaveText("Text to Speech");
});
