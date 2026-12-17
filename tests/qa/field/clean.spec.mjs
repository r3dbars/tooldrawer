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
  const exported = [];
  for (const version of ["clean", "original"]) {
    if (version === "original") await button("Original").click();
    await settled();
    const bytes = await download(page, button("Save " + version + " WAV"), /\.wav$/);
    expect(wav(bytes)).toBeCloseTo(duration, 2);
    const digest = await audio.evaluate(async a => {
      const data = await (await fetch(a.currentSrc)).arrayBuffer();
      return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
    });
    expect([...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]).toEqual(digest);
    exported.push(digest);
  }
  expect(exported[0]).not.toEqual(exported[1]);
  await button("Cleaned").click();

  await studio.getByText("More options", { exact: true }).click();
  await button("Transcribe").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/red kite/i, { timeout: 120_000 });
  await expect(page.locator("#tx-meta")).toContainText("clean.wav");
  const txt = await download(page, page.locator("#tx-txtBtn"), /clean-transcript\.txt$/);
  expect(txt.toString().trim()).toBe(await output.innerText());
});

test("@clean-audio 5.1 center-only speech survives decoding, cleanup and original export", async ({ page }) => {
  await page.goto("/clean-audio");
  const source = await page.evaluate(async () => {
    const bytes = await (await fetch("/examples/story.mp4")).arrayBuffer();
    const ctx = new OfflineAudioContext(1, 1, 24000);
    const clip = await ctx.decodeAudioData(bytes);
    return Array.from(clip.getChannelData(0).slice(0, 96000), s => Math.round(Math.max(-1, Math.min(1, s)) * 32767));
  });
  const { encodeWav } = await import("../../../src/tools/voice.js");
  const samples = new Int16Array(source.length * 6);
  source.forEach((v, i) => { samples[6 * i + 2] = v; });
  const bytes = Buffer.from(await encodeWav([samples], 24000).arrayBuffer());
  bytes.writeUInt16LE(6, 22);
  bytes.writeUInt32LE(24000 * 12, 28);
  bytes.writeUInt16LE(12, 32);
  expect(await page.evaluate(async b64 => {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    const buffer = await ctx.decodeAudioData(Uint8Array.fromBase64(b64).buffer);
    return buffer.numberOfChannels;
  }, bytes.toString("base64"))).toBe(6);
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });
  await studio.locator('input[type="file"]').setInputFiles({ name: "center.wav", mimeType: "audio/wav", buffer: bytes });
  await expect(button("Save clean WAV")).toBeEnabled({ timeout: 60000 });
  const clean = wav(await download(page, button("Save clean WAV"), /clean\.wav$/));
  await button("Original").click();
  const original = wav(await download(page, button("Save original WAV"), /original\.wav$/));
  expect(original).toBeCloseTo(source.length / 24000, 2);
  expect(clean).toBeCloseTo(original, 2);
});
