import { test, expect } from "../fixture.mjs";
import { DRAWERS } from "../../../src/tools/drawers.js";

test.use({ viewport: { width: 320, height: 568 }, hasTouch: true });

async function checkTarget(button, minimum = 40) {
  // Let Playwright scroll and check actionability without opening pickers or starting inference.
  await button.tap({ trial: true });
  await expect(button).toBeInViewport({ ratio: 0.99 });
  const result = await button.evaluate((node, size) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    // Probe both axes through the minimum target, allowing rounded corners.
    const misses = [];
    for (let i = 0.5 - size / 2; i < size / 2; i++) {
      for (const [px, py] of [[x + i, y], [x, y + i]]) {
        if (!node.contains(document.elementFromPoint(px, py))) misses.push([px, py]);
      }
    }
    const overlaps = [];
    for (const peer of document.querySelectorAll("button, a[href], input, select, textarea, summary")) {
      if (peer === node || !peer.checkVisibility() || !peer.getClientRects().length) continue;
      const rect = peer.getBoundingClientRect();
      if (rect.width && rect.height && rect.left < box.right && rect.right > box.left &&
          rect.top < box.bottom && rect.bottom > box.top) {
        overlaps.push(peer.id || peer.outerHTML.slice(0, 90));
      }
    }
    return { left: box.left, right: box.right, scrollX, misses, overlaps };
  }, minimum);
  expect(result.left, button.toString()).toBeGreaterThanOrEqual(0);
  expect(result.right, button.toString()).toBeLessThanOrEqual(320);
  expect(result.scrollX).toBe(0);
  expect(result.misses, button.toString()).toEqual([]);
  expect(result.overlaps, button.toString()).toEqual([]);
}

for (const { id, path } of DRAWERS) {
  test(`@${id} @mobile 320px intake buttons are reachable and separate`, async ({ page }) => {
    await page.goto(path);
    const intake = page.getByRole("main").locator(".studio .intake");
    await checkTarget(intake.locator("button.pick"));
    await checkTarget(intake.locator("button.example"), 32);
    if (id === "spreadsheet") {
      const layout = intake.getByRole("combobox", { name: "Layout" });
      await layout.selectOption("table");
      await checkTarget(layout, 44);
    }
    if (id === "redact" || id === "audiobook") {
      await intake.locator("textarea").fill("A short text for review.");
      await checkTarget(intake.locator("button.primary"));
    }
  });
}

test("@transcribe @mobile 320px audio controls are reachable and separate", async ({ page }) => {
  await page.goto("/transcribe");
  await expect(page.getByRole("button", { name: /choose.*audio/i })).toHaveCount(1);
  for (const selector of ["#tx-pickBtn", "#tx-recBtn"]) {
    await checkTarget(page.locator(selector));
  }
  await checkTarget(page.locator("#tx-sampleBtn"), 32);
});

test("@voice @mobile 320px each sample selects its own script and leaves Play reachable", async ({ page }) => {
  await page.goto("/voice");
  const play = page.locator("#v-playBtn");
  await checkTarget(play);
  await page.locator("#v-speed").selectOption("1.25");
  await checkTarget(page.locator("#v-speed"), 44);
  await page.locator("#v-examples").click();
  const samples = page.locator("#v-chips button[data-sample]");
  await expect(samples).toHaveCount(3);
  for (const sample of await samples.all()) {
    await checkTarget(sample, 32);
    const before = await page.locator("#v-reader").innerText();
    await sample.tap();
    await expect(sample).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#v-reader")).not.toHaveText(before);
    await checkTarget(play);
  }
});
