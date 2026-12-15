import { test, expect } from "../fixture.mjs";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

// Only use the built-in examples here. Reports can include the full editor contents.
if (process.env.QA_DESIGN === "1") {
  for (const tool of TOOL_REGISTRY) {
    test(`@design @results @${tool.id} inspect the loaded editor on phone and desktop`, async ({ page }, info) => {
      await page.goto(tool.path);
      const main = page.getByRole("main");
      await expect(main).toHaveAttribute("data-panel", tool.id);
      if (tool.id === "transcribe") {
        await main.locator("#tx-sampleBtn").click();
        await expect(main.locator("#tx-output")).toContainText(/fellow Americans/i, { timeout: 120_000 });
      } else if (tool.id === "youtube") {
        await main.locator("#yt-url").fill("https://youtu.be/abcDE123_-4");
        await main.locator("#yt-import summary").click();
        await main.locator("#yt-paste").fill("0:12 Start with a sheet of paper.\n0:16 Fold it in half.");
        await main.locator("#yt-use").click();
        await expect(main.locator(".yt-list")).toContainText("Fold it in half.");
      } else if (tool.id === "voice") {
        await main.locator("#v-examples").click();
        await main.locator('[data-sample="draft"]').click();
        await main.locator("#v-playBtn").click();
        await page.waitForFunction(() => window.player?.currentTime > 0.25, null, { timeout: 120_000 });
        await main.getByRole("button", { name: "Pause", exact: true }).click();
      } else {
        await main.locator(".example").click();
        await expect(main.locator(".output")).toBeVisible({ timeout: 120_000 });
        if (tool.id === "cluster") await main.getByRole("button", { name: "Group notes" }).click();
        if (tool.id === "audiobook") await main.getByRole("button", { name: "Make audiobook" }).click();
        await expect(main.locator("progress")).toBeHidden({ timeout: 120_000 });
        await expect(main.locator(".readout")).toHaveText("");
      }
      for (const width of [390, 320, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(() => document.fonts.ready);
        await info.attach(`${tool.id}-result-${width}.png`, {
          body: await page.screenshot({ fullPage: true, animations: "disabled" }), contentType: "image/png",
        });
        const clipped = await main.evaluate(root => [...root.querySelectorAll("button,select,summary")]
          .filter(el => el.checkVisibility() && !el.closest(".gridwrap"))
          .filter(el => {
            const r = el.getBoundingClientRect();
            return r.left < -1 || r.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1;
          })
          .map(el => el.id || el.textContent.slice(0, 40)));
        expect.soft(clipped, `Clipped controls at ${width}px`).toEqual([]);
      }
    });
  }
}
