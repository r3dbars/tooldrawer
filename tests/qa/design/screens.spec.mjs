import { KOKORO_VOICES } from "../../../src/tools/kokoro-voices.js";
import { QUICK_VOICES } from "../../../src/tools/quick-voices.js";
import { expectLiveRoutes } from "../live-tools.mjs";
import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

async function capture(page, info, name, panel) {
  const { width } = page.viewportSize();
  await page.evaluate(() => document.fonts.ready);
  await info.attach(`${name}-${width}.png`, {
    body: await page.screenshot({ fullPage: !panel, animations: "disabled" }),
    contentType: "image/png",
  });
  const root = page.locator("html");
  for (const target of panel ? [root, panel] : [root]) {
    const overflow = await target.evaluate(el => el.scrollWidth - el.clientWidth);
    expect(overflow, `${name} at ${width}px — horizontal overflow in ${target}`).toBeLessThanOrEqual(1);
  }
}

if (process.env.QA_DESIGN === "1") {
  for (const width of [390, 1280]) {
    test.describe(`@design ${width}px`, () => {
      test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion: "reduce" });

      test.beforeEach(async ({ context, baseURL }) => {
        // Keep the review local even when the QA model cache is enabled.
        const origin = new URL(baseURL).origin;
        await context.route(/^https?:/, route =>
          new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      });

      test("home", async ({ page }, info) => {
        await page.goto("/");
        expectLiveRoutes();
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await capture(page, info, "home");
      });

      for (const tool of TOOL_REGISTRY) {
        test(tool.label, async ({ page }, info) => {
          await page.goto(tool.path);
          await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[tool.id] || tool.label);
          await expect(page.locator("main:visible")).toHaveCount(1);
          await capture(page, info, tool.id);
        });
      }

      test("drawer", async ({ page }, info) => {
        await page.goto("/voice");
        await page.locator("#toolSwitch").click();
        const dialog = page.getByRole("dialog", { name: "Tool drawer", exact: true });
        await expect(dialog.getByRole("searchbox", { name: "Search tools" })).toBeVisible();
        await capture(page, info, "drawer", dialog.locator("#drawerSheet"));
      });

      test("voice choices", async ({ page }, info) => {
        await page.goto("/voice");
        await page.locator(".voices summary").click();
        const choices = page.getByRole("radiogroup", { name: "Voice", exact: true });
        // The experimental voices are available only with ?phonon=1.
        await expect(choices.locator(".key:visible .kname")).toHaveText(
          [...KOKORO_VOICES, ...QUICK_VOICES].map(voice => voice.name));
        await capture(page, info, "voice-choices");
      });

      test("connect", async ({ page }, info) => {
        await page.goto("/voice#add-claude");
        const dialog = page.getByRole("dialog", { name: "Add ToolDrawer to your AI", exact: true });
        await expect(dialog.locator("#addTitle")).toBeVisible();
        await capture(page, info, "connect", dialog);
      });

      test("docs", async ({ page }, info) => {
        await page.goto("/docs");
        await expect(page.locator("h1")).toHaveText("How ToolDrawer works");
        await capture(page, info, "docs");
      });
    });
  }
}
