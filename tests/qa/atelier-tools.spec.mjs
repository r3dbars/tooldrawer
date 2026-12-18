import { test, expect } from "./fixture.mjs";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";

const tools = TOOLS_CATALOG.filter(t => t.status === "live");

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("@site @atelier the catalog lists 44 live standalone tools", () => {
  expect(tools).toHaveLength(44);
  expect(new Set(tools.map(t => t.path)).size).toBe(44);
});

tools.forEach((tool, i) => {
  const scheme = i % 2 ? "light" : "dark";
  test(`@site @atelier ${tool.path} loads standalone in ${scheme}`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL).origin;
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    // No live calls: only the local Worker answers.
    await page.context().route("**/*", route => {
      const url = route.request().url();
      if (new URL(url).origin === origin || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
      return route.abort();
    });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });

    const response = await page.goto(tool.path);
    expect(response.ok()).toBe(true);
    expect(new URL(page.url()).pathname).toBe(tool.path);
    await page.evaluate(() => document.fonts.ready);

    await expect(page.locator("body.standalone")).toHaveCount(1);
    await expect(page.locator("#app")).toHaveCount(1);
    await expect(page.locator("#app")).toBeVisible();

    const name = page.locator('a[aria-label="ToolDrawer home"] .atelier-name');
    await expect(name).toHaveCount(1);
    await expect(name).toBeVisible();
    await expect(name).toHaveText("oolDrawer");

    expect(await page.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(scheme === "dark");

    const width = page.viewportSize().width;
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
    await expect.poll(() => page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width + 1);

    expect(errors, `page errors on ${tool.path}`).toEqual([]);
  });
});
