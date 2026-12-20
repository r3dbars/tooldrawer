import { test, expect, download } from "./fixture.mjs";

function parseWav(buf) {
  expect(buf.subarray(0, 4).toString("ascii")).toBe("RIFF");
  expect(buf.subarray(8, 12).toString("ascii")).toBe("WAVE");
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  const dataLen = buf.readUInt32LE(40);
  let peak = 0;
  for (let i = 44; i + 1 < Math.min(buf.length, 44 + dataLen); i += 16) {
    const v = Math.abs(buf.readInt16LE(i));
    if (v > peak) peak = v;
  }
  return { channels, sampleRate, bits, dataLen, peak };
}

test("@split-song website runs the sample, toggles Karaoke and saves real stereo WAVs", async ({ page }) => {
  await page.goto("/split-song");
  const panel = page.locator('[data-panel="split-song"]');
  await panel.getByText("Try a sample", { exact: true }).click();
  await expect(panel.locator("progress")).toBeHidden({ timeout: 150_000 });
  expect(await panel.locator(".readout .note").textContent()).toBe("");

  for (const stem of ["Vocals", "Drums", "Bass", "Other"]) {
    await expect(panel.getByRole("button", { name: `Toggle ${stem}` })).toBeVisible();
  }

  // Karaoke mutes vocals and keeps drums, bass and other active.
  await panel.getByRole("button", { name: "Karaoke", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Toggle Vocals" })).toHaveAttribute("aria-pressed", "false");
  await expect(panel.getByRole("button", { name: "Toggle Drums" })).toHaveAttribute("aria-pressed", "true");

  const karaoke = await download(page, panel.getByRole("button", { name: "Save WAV", exact: true }), /-karaoke\.wav$/);
  const kInfo = parseWav(karaoke);
  expect(kInfo.channels).toBe(2);
  expect(kInfo.sampleRate).toBe(44100);
  expect(kInfo.bits).toBe(16);
  expect(kInfo.dataLen).toBeGreaterThan(400_000);
  expect(kInfo.peak).toBeGreaterThan(500);

  // Also export an individual stem WAV.
  const drums = await download(page, panel.getByRole("button", { name: "Save Drums WAV" }), /-drums\.wav$/);
  const dInfo = parseWav(drums);
  expect(dInfo.channels).toBe(2);
  expect(dInfo.sampleRate).toBe(44100);
  expect(dInfo.peak).toBeGreaterThan(200);
});
