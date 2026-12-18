import { test, expect } from "../fixture.mjs";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

test.use({ reducedMotion: "reduce", viewport: { width: 559, height: 900 } });

// Opening a model tool prepares its pinned runtime library about 250 ms later.
// Whether that lands before the last resize depends on the machine, and the
// preparation must stay quiet when the library is blocked (craft-failure.spec.mjs).
// Any other off-origin request, and any model file, still fails the test.
const RUNTIME = /^https:\/\/cdn\.jsdelivr\.net\/npm\/(?:@huggingface\/transformers|onnxruntime-web)@\d+\.\d+\.\d+(?:\/dist\/[\w.-]+\.m?js)?$/;

for (const { id, path } of TOOL_REGISTRY) {
  test(`@design @resize @${id} stays stable across the 560px breakpoint`, async ({ page, context, baseURL }) => {
    if (id === "voice") await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
    const blocked = [];
    const origin = new URL(baseURL).origin;
    await context.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && !/\.(onnx(?:_data)?|bin|wasm|safetensors|traineddata)(\.gz)?$/i.test(url.pathname))
        return route.continue();
      blocked.push(url.href);
      return route.abort();
    });

    await page.goto(path);
    const panel = page.locator(`main[data-panel="${id}"]`);
    const action = panel.locator(id === "voice" ? "#v-playBtn" :
      id === "youtube" ? "#yt-submit" : id === "transcribe" ? "#tx-browse" : ".intake button.pick");
    const draft = id === "redact" || id === "audiobook" ? panel.locator(".intake textarea") : null;
    if (id === "voice") {
      await panel.locator("#v-examples").click();
      await panel.locator('[data-sample="pitch"]').click();
      await panel.locator(".voices summary").click();
    }
    if (draft) await draft.fill("Keep this draft through resize.");
    await page.evaluate(() => document.fonts.ready);

    // Resize the same document in both directions so a reset cannot hide behind a reload.
    let initial;
    for (const width of [559, 561, 768, 1024, 559]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(action).toBeVisible();
      const layout = await action.evaluate(async button => {
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const box = () => {
          const { x, y, width, height } = button.getBoundingClientRect();
          return { x, y: y + scrollY, width, height };
        };
        await frame();
        const before = box();
        await frame();
        const containers = [document.documentElement, button.closest("main"), button];
        return { before, after: box(), overflow: Math.max(...containers.map(el => el.scrollWidth - el.clientWidth)) };
      });
      const label = `${id} at ${width}px`;
      expect(layout.overflow, label).toBeLessThanOrEqual(1);
      expect(layout.after, label).toEqual(layout.before);
      expect(layout.after.x, label).toBeGreaterThanOrEqual(0);
      expect(layout.after.x + layout.after.width, label).toBeLessThanOrEqual(width + 1);
      initial ??= layout.after;
      if (width === 559) expect(layout.after, label).toEqual(initial);
      if (id === "voice") {
        await expect(panel.locator('[data-sample="pitch"]')).toHaveAttribute("aria-pressed", "true");
        await expect(panel.locator("#v-keys")).toBeVisible();
      }
      if (draft) await expect(draft).toHaveValue("Keep this draft through resize.");
    }
    expect(blocked.filter(url => !RUNTIME.test(url))).toEqual([]);
  });
}
