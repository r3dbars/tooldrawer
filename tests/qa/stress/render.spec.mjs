import { test, expect, download } from "../fixture.mjs";

test("@caption cancelling a live render preserves subtitle editing without a stale video", async ({ page }) => {
  // Observe the native encoder through its final asynchronous stop event.
  await page.addInitScript(() => {
    window.MediaRecorder = class extends MediaRecorder {
      start(...args) {
        const tracks = this.stream.getTracks();
        this.addEventListener("stop", () => {
          window.renderStopped = tracks.map(track => [track.kind, track.readyState]).sort();
        }, { once: true });
        super.start(...args);
      }
    };
  });
  await page.goto("/caption");
  const panel = page.locator('main[data-panel="caption"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const cue = panel.getByRole("textbox", { name: /^Caption at / }).first();
  const video = panel.locator("video");
  await button("Try a sample").click();
  await expect(cue).toHaveValue(/kite/i, { timeout: 120_000 });
  const source = await video.evaluate(player => player.src);

  await button("Create video").click();
  await expect(panel.getByRole("status")).toContainText("Rendering video");
  await expect.poll(() => panel.locator("progress").evaluate(bar => bar.value)).toBeGreaterThan(0);
  await button("Cancel").click();
  await expect(panel.getByRole("status")).toContainText("Stopped");
  await expect.poll(() => page.evaluate(() => window.renderStopped)).toEqual([
    ["audio", "ended"], ["video", "ended"],
  ]);

  async function expectOnlySource() {
    await expect(video).toHaveCount(1);
    await expect(video).toHaveJSProperty("src", source);
    await expect(panel.getByRole("button", { name: /^Save (MP4|WEBM)$/i })).toHaveCount(0);
  }
  // Editing a cue clears any rendered result, so check before editing too.
  await expectOnlySource();
  const edited = "The kite sailed over the trees.";
  await cue.fill(edited);
  for (const format of ["SRT", "VTT"]) {
    const bytes = await download(page, button("Save " + format), new RegExp("^captions\\." + format.toLowerCase() + "$"));
    const text = bytes.toString();
    expect(text.startsWith("WEBVTT")).toBe(format === "VTT");
    expect(text.split("\n\n").find(block => block.includes(" --> ")).split("\n")[2]).toBe(edited);
  }
  await expect(cue).toHaveValue(edited);
  await expect(button("Create video")).toBeEnabled();
  await expectOnlySource();
});
