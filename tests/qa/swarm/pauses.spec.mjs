import { readFile } from "node:fs/promises";
import { encodeWav } from "../../../src/tools/voice.js";
import { test, expect, download, wav } from "../fixture.mjs";

test("@clean-audio Shorten pauses removes the long gap from the saved WAV", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });

  const story = await readFile(new URL("../../../public/examples/story.mp4", import.meta.url), "base64");
  const rate = 24000;
  const samples = await page.evaluate(async ({ story, rate }) => {
    const bytes = Uint8Array.from(atob(story), c => c.charCodeAt(0));
    const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes.buffer);
    return Array.from(audio.getChannelData(0), x => Math.round(Math.max(-1, Math.min(1, x)) * 32767));
  }, { story, rate });
  const speech = Int16Array.from(samples);
  const input = encodeWav([speech, new Int16Array(3 * rate), speech], rate);
  await studio.locator('input[type="file"]').setInputFiles({
    name: "paused-story.wav", mimeType: input.type, buffer: Buffer.from(await input.arrayBuffer()),
  });

  const save = button("Save clean WAV");
  await expect(save).toBeEnabled({ timeout: 120_000 });
  const before = wav(await download(page, save, /\.wav$/));
  expect(before).toBeCloseTo(2 * speech.length / rate + 3, 2);

  await studio.getByText("More options", { exact: true }).click();
  await button("Shorten pauses").click();
  const after = wav(await download(page, button("Save shortened WAV"), /\.wav$/));
  expect(before - after).toBeGreaterThan(1);
  expect(after).toBeGreaterThan(speech.length / rate);
  const player = studio.locator("audio");
  await expect.poll(() => player.evaluate(a => a.duration)).toBeCloseTo(after, 2);
  await expect(button("Shortened")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await button("Undo").click();
  await expect(button("Shortened")).toHaveCount(0);
  await expect.poll(() => player.evaluate(a => a.duration)).toBeCloseTo(before, 2);
  await button("Shorten pauses").click();
  await button("Transcribe").click();
  await expect(page.locator("#tx-output")).toContainText(/red kite/i, { timeout: 120_000 });
  await expect(page.locator("#tx-meta")).toContainText("shortened.wav");
});
