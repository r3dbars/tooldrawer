import { test, expect } from "./fixture.mjs";

for (const width of [320, 360, 390]) {
  test.describe(width + "px", () => {
    test.use({ viewport: { width, height: 780 }, hasTouch: true });

    test("@compact add dialog tabs and close are 44px touch targets", async ({ page }) => {
      await page.goto("/voice#add-claude");
      const modal = page.locator("#addModal");
      await expect(modal).toBeVisible();
      await modal.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      const targets = modal.locator("[data-host], [data-close]");
      expect(await targets.count()).toBeGreaterThan(1);
      for (const target of await targets.all()) {
        const box = await target.boundingBox();
        const name = (await target.getAttribute("aria-label")) || (await target.textContent()).trim();
        // Subpixel layout can report 43.99998 for a 44px box.
        expect(Math.round(box.width), name + " width").toBeGreaterThanOrEqual(44);
        expect(Math.round(box.height), name + " height").toBeGreaterThanOrEqual(44);
      }
    });
  });
}
