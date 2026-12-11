import { test, expect, download, wav } from "../fixture.mjs";

test("@clean-audio @transcribe keep the seek position across comparisons and transcribe the cleaned story", async ({ page }) => {
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });
  await studio.locator('input[type="file"]').setInputFiles("public/examples/story.mp4");
  await expect(button("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 120_000 });
  const audio = studio.locator("audio");
  const time = () => audio.evaluate(a => a.currentTime);
  const settled = () => expect.poll(() => audio.evaluate(a =>
    a.currentSrc === a.src && a.readyState >= 2 && !a.seeking
  )).toBe(true);
  await settled();
  const duration = await audio.evaluate(a => a.duration);
  const cleaned = await audio.evaluate(a => a.currentSrc);
  const seek = studio.getByRole("slider", { name: "Seek playback" });
  await seek.press("PageUp");
  await seek.press("PageUp");
  await settled();
  expect(await time()).toBeCloseTo(duration * 0.2, 2);

  let original;
  for (const playing of [false, true]) {
    if (playing) {
      await button("Play").click();
      await expect.poll(time).toBeGreaterThan(duration * 0.2 + 0.1);
    }
    for (const name of ["Original", "Cleaned"]) {
      const before = await time();
      const start = Date.now();
      await button(name).click();
      await expect(button(name)).toHaveAttribute("aria-pressed", "true");
      await settled();
      const after = await time();
      const src = await audio.evaluate(a => a.currentSrc);
      if (name === "Original") original ??= src;
      expect(original).not.toBe(cleaned);
      expect(src).toBe(name === "Original" ? original : cleaned);
      expect(await audio.evaluate(a => a.paused)).toBe(!playing);
      if (playing) {
        expect(after).toBeGreaterThanOrEqual(before - 0.05);
        expect(after - before).toBeLessThan((Date.now() - start) / 1000 + 0.1);
        await expect.poll(time).toBeGreaterThan(after + 0.1);
      } else {
        expect(after).toBeCloseTo(before, 2);
      }
    }
  }
  await button("Pause").click();
  expect(wav(await download(page, button("Save clean WAV"), /clean\.wav$/))).toBeCloseTo(duration, 2);

  await button("Transcribe").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/red kite/i, { timeout: 120_000 });
  await expect(page.locator("#tx-meta")).toContainText("clean.wav");
  const txt = await download(page, page.locator("#tx-txtBtn"), /clean-transcript\.txt$/);
  expect(txt.toString().trim()).toBe(await output.innerText());
});
