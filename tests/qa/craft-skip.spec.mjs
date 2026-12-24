import { websiteApps } from "../../src/website.js";
import { test, expect } from "./fixture.mjs";

// The first Tab stop is a visible "Skip to …" link. Activating it from the
// keyboard moves focus past the site navigation to the page's own controls.

const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    const box = el?.getBoundingClientRect();
    return {
      body: !el || el === document.body,
      link: el?.matches("a[href]") && /^skip\b/i.test(el.textContent.trim()),
      // Site navigation: the header's links and any nav outside main. The
      // home page's tool shortcuts are a nav inside main, which is the
      // content the skip link should reach.
      inNav: !!el?.closest('header,[role="banner"]') ||
        !!el?.closest('nav,[role="navigation"]') && !el.closest('main,[role="main"]'),
      inMain: !!el?.closest('main,[role="main"]'),
      seen: !!box && box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight,
    };
  });

for (const path of ["/", "/tools", ...Object.keys(websiteApps).map(id => "/" + id)]) {
  test(`@craft keyboard skip link on ${path}`, async ({ page }) => {
    await page.goto(path === "/" ? "/#second" : path);
    await page.locator("body").focus();
    await page.keyboard.press("Tab");
    const first = await focused(page);
    expect(first.link, "first Tab stop is a skip link").toBe(true);
    expect(first.seen, "skip link shows when focused").toBe(true);
    const before = page.url();

    await page.keyboard.press("Enter");
    let after = await focused(page);
    // A plain #fragment link moves the Tab start point rather than focus.
    if (after.body || after.link) {
      await page.keyboard.press("Tab");
      after = await focused(page);
    }
    expect(after.body || after.link, "focus left the skip link").toBe(false);
    expect(after.inNav, "focus skipped the navigation").toBe(false);
    if (path === "/") expect(after.inMain, "focus reached the home page content").toBe(true);
    expect(after.seen, "focused control is on screen").toBe(true);
    expect(new URL(page.url()).pathname).toBe(new URL(before).pathname);
  });
}
