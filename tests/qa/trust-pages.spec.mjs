import { test, expect } from "./fixture.mjs";
import { LOCAL_MCP_COMMAND } from "../../src/connectors.js";

// Directory reviewers open these pages first. Check each at desktop and phone
// widths: no console errors, no sideways scroll, a footer that clears the
// bottom edge, and same-site links and anchors that resolve.
const PAGES = ["/docs", "/support", "/privacy", "/terms"];
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 900 },
  { name: "phone", width: 390, height: 844 },
];

for (const path of PAGES) {
  test(`@site @desktop @mobile ${path} reads cleanly on desktop and phone`, async ({ page, request }) => {
    // The local Worker runs with APP_METRICS off, so the diagnostics collector answers 404 here.
    const collector = (url) => new URL(url).pathname === "/api/events";
    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      if (msg.text().startsWith("Failed to load resource") && collector(msg.location().url)) return;
      consoleErrors.push(msg.text());
    });
    page.on("response", (res) => { if (res.status() >= 400 && !collector(res.url())) consoleErrors.push(`${res.status()} ${res.url()}`); });

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      expect((await page.goto(path)).ok()).toBe(true);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.locator("h1").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} ${viewport.name} overflow`)
        .toBeLessThanOrEqual(viewport.width);

      // The footer keeps a safe-area inset and its last link is reachable above the bottom edge.
      expect(await page.evaluate(() => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
        .some((rule) => rule.selectorText === ".foot" && rule.cssText.includes("safe-area-inset-bottom"))),
      "footer pads for the home indicator").toBe(true);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const last = page.locator(".foot-links a").last();
      await expect(last).toBeInViewport();
      const box = await last.boundingBox();
      expect(box.y + box.height, `${path} ${viewport.name} footer clearance`).toBeLessThanOrEqual(viewport.height + 1); // sub-pixel rounding
      // WCAG 2.2 AA target size. The atelier page style sets 32 px footer links.
      expect(box.height).toBeGreaterThanOrEqual(24);
    }

    const links = await page.locator("main a[href]").evaluateAll((nodes) =>
      nodes.map((a) => ({ href: a.href, hash: a.hash, path: a.pathname, origin: a.origin })));
    const own = new URL(page.url()).origin;
    const ids = new Set(await page.locator("[id]").evaluateAll((nodes) => nodes.map((n) => n.id)));
    const checked = new Set();
    for (const link of links) {
      if (link.origin !== own) continue;
      if (link.path === path && link.hash) {
        expect(ids.has(link.hash.slice(1)), `${path} anchor ${link.hash}`).toBe(true);
        continue;
      }
      if (checked.has(link.path)) continue;
      checked.add(link.path);
      const res = await request.get(link.path, { maxRedirects: 0 });
      expect(res.status(), `${path} -> ${link.path}`).toBeLessThan(400);
    }
    expect(consoleErrors, `${path} console errors`).toEqual([]);
  });
}

test("@site @desktop docs copy the local agent commands and link the Glama listing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  // The link names a closed topic, and the page opens it.
  await page.goto("/docs#coding-agents");
  const local = page.locator("#coding-agents ~ .codebox").filter({ hasText: LOCAL_MCP_COMMAND }).first();
  await expect(local.locator("code")).toContainText(LOCAL_MCP_COMMAND);
  const button = local.locator(".copy");
  await button.click();
  await expect(button).toHaveText("Copied");
  expect(await page.evaluate(() => window.copied)).toContain(LOCAL_MCP_COMMAND);
  await page.goto("/docs#listings");
  await expect(page.locator('#listings ~ p a[href^="https://glama.ai/mcp/connectors/"]')).toBeVisible();

  const card = await (await page.request.get("/mcp/server-card")).json();
  expect(card.name).toBe("io.github.r3dbars/tooldrawer");
  await expect(page.locator("#listings ~ p code").first()).toHaveText(card.name);
});

test("printing opens every topic, then closes the ones it opened", async ({ page }) => {
  await page.goto("/support#privacy");
  const closed = page.locator("details:not([open])");
  const before = await closed.count();
  expect(before).toBeGreaterThan(5);
  await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
  await expect(closed).toHaveCount(0);
  await page.evaluate(() => dispatchEvent(new Event("afterprint")));
  await expect(closed).toHaveCount(before);
});
