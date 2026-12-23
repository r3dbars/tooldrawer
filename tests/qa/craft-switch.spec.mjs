import { test, expect } from "./fixture.mjs";
import { siteTools } from "../../src/worker/site-tools.js";

// Visit every tool once in a seeded order through the drawer, with random
// Back and Forward steps, and check that a Text to Speech draft survives.
// The fixture fails the test on uncaught errors or unexpected writes.

function shuffled(seed) {
  let state = seed;
  const rnd = (n) => Math.floor(((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  const order = siteTools.map((t) => t.id).filter((id) => id !== "voice");
  for (let i = order.length - 1; i > 0; i--) {
    const j = rnd(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { order: [...order, "voice"], rnd };
}

for (const { width, height, scheme } of [
  { width: 320, height: 568, scheme: "dark" },
  { width: 390, height: 844, scheme: "light" },
  { width: 768, height: 840, scheme: "dark" },
  { width: 1440, height: 840, scheme: "light" },
]) {
  test("@craft shuffled switch keeps history and drafts at " + width, async ({ page }) => {
    test.setTimeout(180_000);
    expect(siteTools.map(t => t.id)).toEqual(["voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video"]);
    const seed = Number(process.env.QA_SEED ?? 0xb186199) + width;
    const { order, rnd } = shuffled(seed);
    const draft = "QA " + seed + " · Keep my draft 🪁.";

    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/voice");
    await page.locator("#v-editBtn").click();
    await page.locator("#v-editor").fill(draft);
    await page.locator("#v-editor").press("Escape");
    await expect(page.locator("#v-reader")).toHaveText(draft);

    const at = async (id, via) => {
      await expect(page.locator("main:visible"), via + " " + id).toHaveAttribute("data-panel", id);
      expect(new URL(page.url()).pathname, via + " " + id).toBe("/" + id);
      const overflow = await page.evaluate(
        () => Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) - innerWidth,
      );
      expect.soft(overflow, id + " overflows at " + width).toBeLessThanOrEqual(1);
    };

    let prev = "voice";
    for (const id of order) {
      await page.locator("#toolSwitch").click();
      await page.locator("#drawerSearch").fill(siteTools.find((t) => t.id === id).name);
      await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
      await at(id, "switch");
      if (rnd(4) === 0) {
        await page.goBack();
        await at(prev, "back");
        await page.goForward();
        await at(id, "forward");
      }
      prev = id;
    }
    await expect(page.locator("#v-reader")).toHaveText(draft);
  });
}
