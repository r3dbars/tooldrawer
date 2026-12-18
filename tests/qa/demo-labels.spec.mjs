import { test, expect } from "./fixture.mjs";

const overlaps = (a, b) =>
  a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;

for (const width of [320, 360, 390]) {
  test.describe(width + "px", () => {
    test.use({ viewport: { width, height: 780 }, hasTouch: true });

    test("@compact demo chooser labels are legible, unclipped and apart", async ({ page }) => {
      await page.goto("/?atelier=1&walk=0");
      const buttons = page.locator("#chooser button");
      await expect(buttons.first()).toBeVisible();
      const labels = await buttons.evaluateAll((els) =>
        els.map((button) => {
          const span = button.querySelector("span");
          const r = span.getBoundingClientRect();
          return {
            name: button.getAttribute("aria-label"),
            size: parseFloat(getComputedStyle(span).fontSize),
            clipped: span.scrollWidth > span.clientWidth + 1 || span.scrollHeight > span.clientHeight + 1,
            box: { x: r.x, y: r.y, width: r.width, height: r.height },
          };
        }),
      );
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        expect(label.size, label.name + " font size").toBeGreaterThanOrEqual(12);
        expect(label.clipped, label.name + " clipped").toBe(false);
        expect(label.box.x, label.name + " left edge").toBeGreaterThanOrEqual(0);
        expect(label.box.x + label.box.width, label.name + " right edge").toBeLessThanOrEqual(width);
      }
      for (const [i, a] of labels.entries())
        for (const b of labels.slice(i + 1))
          expect(overlaps(a.box, b.box), a.name + " overlaps " + b.name).toBe(false);
    });

    test("@compact add dialog tabs and close are 44px touch targets", async ({ page }) => {
      await page.goto("/?atelier=1#add-claude");
      const modal = page.locator("#addModal");
      await expect(modal).toBeVisible();
      await modal.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
      const targets = modal.locator("[data-host], [data-close]");
      expect(await targets.count()).toBeGreaterThan(1);
      for (const target of await targets.all()) {
        const box = await target.boundingBox();
        const name = (await target.getAttribute("aria-label")) || (await target.textContent()).trim();
        expect(box.width, name + " width").toBeGreaterThanOrEqual(44);
        expect(box.height, name + " height").toBeGreaterThanOrEqual(44);
      }
    });
  });
}
