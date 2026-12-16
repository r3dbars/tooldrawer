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

test.describe("Voice cards", () => {
  test.use({ viewport: { width: 320, height: 780 }, hasTouch: true });
  test("@compact-player Play previews a voice and the rest of its card selects it", async ({ page }) => {
    await page.goto("/compare-apps?tool=voice");
    const panel = page.frameLocator("#panel");
    const summary = panel.locator(".voices summary");
    await summary.tap();
    const keys = panel.locator("#v-keys");
    const cards = keys.locator(".voice-row");
    const marks = await cards.evaluateAll(rows => rows.map(row => ({
      name: row.querySelector(".kname").textContent,
      top: row.getBoundingClientRect().top,
      dots: row.querySelector(".key svg").innerHTML
    })));
    expect(marks.slice(0, 3).map(m => m.name)).toEqual(["Heart", "Nova", "George"]);
    expect(new Set(marks.slice(0, 3).map(m => m.top)).size).toBe(1);
    expect(new Set(marks.map(m => m.dots)).size).toBe(marks.length);
    expect(marks.every(m => m.dots.includes("circle"))).toBe(true);
    expect(await keys.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const preview = keys.getByRole("button", { name: "Hear Nova" });
    const play = preview.locator("path"), stop = preview.locator("rect");
    await expect(play).toBeVisible();
    await expect(stop).toBeHidden();
    await preview.tap();
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await expect(stop).toBeVisible();
    await expect(play).toBeHidden();
    await expect(summary).toContainText("Heart");
    await preview.tap();
    await expect(preview).toHaveAttribute("aria-pressed", "false");
    await expect(play).toBeVisible();
    await keys.getByRole("radio", { name: /^Nova/ }).locator("svg").tap();
    await expect(keys).toBeHidden();
    await expect(summary).toContainText("Nova");
    expect(await summary.locator("svg").innerHTML()).toBe(marks[1].dots);
  });
});
