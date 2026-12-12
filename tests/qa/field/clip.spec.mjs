import { createHash } from "node:crypto";
import { test, expect, download, wav } from "../fixture.mjs";

test("@clip manual trim previews and exports the chosen range, then phrase picks reset it", async ({ page }) => {
  await page.goto("/clip");
  const panel = page.locator("main:not([hidden]) .studio");
  const button = name => panel.getByRole("button", { name, exact: true });
  const start = panel.getByLabel("Start in seconds");
  const end = panel.getByLabel("End in seconds");
  const preview = button("Play clip");
  const save = button("Save clip WAV");
  const audio = panel.locator("audio");
  const phrases = panel.locator(".quotes button");
  await button("Try a sample").click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 120_000 });
  await expect(panel.locator(".readout")).toHaveText("");
  await expect(phrases.first()).toHaveAttribute("aria-pressed", "true");
  const original = [await start.inputValue(), await end.inputValue()];

  const from = 0.5, to = 1.75;
  await expect(start).toHaveAttribute("inputmode", "decimal");
  await start.fill("0,49");
  await start.press("ArrowUp");
  await expect(start).toHaveValue("0.50");
  await start.fill("0,5");
  await end.fill(String(to));
  await audio.evaluate(a => {
    a.addEventListener("playing", () => { window.previewStart = a.currentTime; }, { once: true });
  });
  await preview.click();
  await expect.poll(() => page.evaluate(() => window.previewStart)).toBeDefined();
  expect(await page.evaluate(() => window.previewStart)).toBeCloseTo(from, 1);
  await expect.poll(() => audio.evaluate(a => a.paused)).toBe(true);
  const stopped = await audio.evaluate(a => a.currentTime);
  expect(stopped).toBeGreaterThanOrEqual(to);
  expect(stopped).toBeLessThan(to + 0.15);

  // Compare the PCM with the selected samples so a same-length export from zero fails.
  const expected = await audio.evaluate(async (a, [from, to]) => {
    const source = await (await fetch(a.src)).arrayBuffer();
    const bytesPerSecond = new DataView(source).getUint32(28, true);
    const pcm = source.slice(44 + from * bytesPerSecond, 44 + to * bytesPerSecond);
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pcm)));
  }, [from, to]);
  const bytes = await download(page, save, /\.wav$/);
  expect(wav(bytes)).toBeCloseTo(to - from, 3);
  expect(createHash("sha256").update(bytes.subarray(44)).digest()).toEqual(Buffer.from(expected));

  const duration = await audio.evaluate(a => a.duration);
  for (const [a, b] of [[-0.1, to], [from, duration + 1], [from, from], [to, from]]) {
    await start.fill(String(a));
    await end.fill(String(b));
    await expect(save).toBeDisabled();
    await expect(preview).toBeDisabled();
  }

  await phrases.nth(1).click();
  await expect(phrases.nth(1)).toHaveAttribute("aria-pressed", "true");
  const nextStart = Number(await start.inputValue());
  expect(nextStart).toBeGreaterThan(Number(original[0]));
  expect(Number(await end.inputValue())).toBeGreaterThan(nextStart);
  await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeCloseTo(nextStart, 2);
  await expect(save).toBeEnabled();
  await expect(preview).toBeEnabled();
  await phrases.first().click();
  await expect(start).toHaveValue(original[0]);
  await expect(end).toHaveValue(original[1]);
  await expect(panel.locator(".quotes [aria-pressed=true]")).toHaveCount(1);
  await button("Start over").click();
  await expect(button("Try a sample")).toBeVisible();
  await expect(audio).toHaveCount(0);
});
