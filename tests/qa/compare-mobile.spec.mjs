import { test, expect } from "./fixture.mjs";

const inside = (inner, outer) =>
  inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

for (const [width, height] of [[360, 780], [390, 844]]) {
  test.describe(width + "x" + height, () => {
    test.use({ viewport: { width, height }, hasTouch: true });

    test("@compact compare-apps shows a full Play key in the first simulated chat view", async ({ page }) => {
      await page.goto("/compare-apps");
      const view = { x: 0, y: 0, width, height };
      await expect(page.getByRole("heading", { name: "Simulated chat" })).toBeVisible();
      await expect(page.getByText("The chat is simulated in your browser.")).toBeVisible();
      const frame = page.locator("#panel");
      await expect(frame).toHaveAttribute("title", "ToolDrawer in the simulated chat");

      const play = page.frameLocator("#panel").locator('#v-playBtn:visible').first();
      await expect(play).toBeVisible();
      expect(await page.evaluate(() => scrollY)).toBe(0);
      const [box, playBox] = [await frame.boundingBox(), await play.boundingBox()];
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(inside(playBox, box), "Play inside chat frame").toBe(true);
      expect(inside(playBox, view), "Play inside first viewport").toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      const main = page.locator("main");
      const tab = (name) => page.getByRole("group", { name: "Preview mode" }).getByRole("button", { name });
      await tab("On the web").click();
      await expect(main).toHaveAttribute("data-view", "web");
      await expect(tab("On the web")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#site")).toBeVisible();
      await expect(page.locator("#agent")).toBeHidden();
      await tab("In chat").click();
      await expect(main).toHaveAttribute("data-view", "chat");
      await expect(tab("In chat")).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#agent")).toBeVisible();
      await expect(page.locator("#site")).toBeHidden();
    });
  });
}
