import { test, expect, download } from "./fixture.mjs";
import { videoStats, EDIT_VIDEO_READY } from "./helpers/video.mjs";

test("@e2e @add-captions website transcribes, corrects and burns captions into a video", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(EDIT_VIDEO_READY);
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  await button("Try a sample").click();
  await expect(button("One word")).toHaveAttribute("aria-pressed", "true", { timeout: EDIT_VIDEO_READY });
  await button("Play").click();
  await expect.poll(() => panel.locator("video").evaluate(v => v.currentTime)).toBeGreaterThan(0.6);
  await button("Pause").click();
  for (const name of ["Karaoke", "Stack", "Editorial", "Classic", "One word", "Highlight"]) {
    await button(name).click();
    await expect(button(name)).toHaveAttribute("aria-pressed", "true");
  }
  await button("Mint").click();
  await panel.locator("summary").click();
  const fields = panel.locator(".cc-words input");
  const transcript = await fields.evaluateAll(items => items.map(x => x.value).join(" "));
  expect(transcript).toMatch(/started this podcast in a closet/i);
  expect(transcript).toMatch(/studio/i);
  await fields.nth(3).fill("show");
  await fields.nth(3).press("Enter");
  await expect(fields.nth(3)).toHaveValue("show");
  const bytes = await download(page, button("Save video"), /-captioned\.(mp4|webm)$/);
  const stats = await videoStats(page, bytes);
  expect([stats.width, stats.height]).toEqual([540, 960]);
  expect(stats.duration).toBeCloseTo(4.58, 0);
  expect(stats.speech).toBeGreaterThan(2);
  // Compare the colored word with the silence between sentences. The
  // original picture has no mint block in this part of the image.
  const pixels = await page.evaluate(async data => {
    const video = document.createElement("video");
    video.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
    const g = new OffscreenCanvas(540, 960).getContext("2d");
    const count = async time => {
      await new Promise(resolve => { video.onseeked = resolve; video.currentTime = time; });
      g.drawImage(video, 0, 0);
      const p = g.getImageData(0, 540, 540, 300).data;
      let n = 0;
      for (let i = 0; i < p.length; i += 4) if (p[i] < 170 && p[i+1] > 228 && p[i+2] < 215) n++;
      return n;
    };
    const counts = [await count(1.12), await count(2.75), await count(3.85)];
    URL.revokeObjectURL(video.src);
    return counts;
  }, bytes.toString("base64"));
  expect(pixels[0]).toBeGreaterThan(500);
  expect(pixels[1]).toBeLessThan(100);
  expect(pixels[2]).toBeGreaterThan(500);
});
