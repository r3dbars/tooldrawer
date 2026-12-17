import { test, expect, download, wav } from "./fixture.mjs";

// Clean Audio is a comparison. Someone stops at a moment, switches between
// Original and Cleaned to hear the same words both ways, then saves the
// version they picked. A stand-in noise model halves every sample and keeps
// RNNoise's two-frame delay, so every exported sample has a known value and a
// timeline slip of a single 10 ms frame fails. The real model is covered by
// craft-clean.spec.mjs and field/clean.spec.mjs.

const RATE = 48000;
const FRAME = 480;

async function standInModel(page) {
  await page.route(/^https:\/\/cdn\.jsdelivr\.net\/npm\/@shiguredo\/rnnoise-wasm@[^/]+\/dist\/rnnoise\.js$/, route => route.fulfill({
    contentType: "text/javascript",
    headers: { "access-control-allow-origin": "*" },
    body: `export const Rnnoise = { load: async () => ({
      frameSize: ${FRAME},
      createDenoiseState() {
        let held = new Float32Array(${FRAME}), delayed = held;
        return {
          processFrame(frame) {
            const next = frame.map(v => v * 0.5);
            frame.set(delayed);
            delayed = held;
            held = next;
          },
          destroy() {},
        };
      },
    }) };`,
  }));
}

// Mono 16-bit speech stand-in: a pitch that steps up each second marks the
// position, and seeded hiss makes any shifted window differ.
function recording(seconds, seed) {
  const samples = new Int16Array(Math.round(seconds * RATE));
  let state = seed;
  for (let i = 0; i < samples.length; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const pitch = 220 + 110 * Math.floor(i / RATE);
    const tone = 0.3 * Math.sin((2 * Math.PI * pitch * i) / RATE);
    samples[i] = Math.round(32767 * (tone + 0.05 * (state / 2 ** 31 - 1)));
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(samples.byteLength, 40);
  return { samples, buffer: Buffer.concat([header, Buffer.from(samples.buffer)]) };
}

// What the app writes for a decoded sample at a given gain.
const exported = (s, gain) => Math.round(Math.max(-1, Math.min(1, (s * gain) / 32768)) * 32767);

function pcm(bytes) {
  expect(bytes.readUInt32LE(24)).toBe(RATE);
  expect(bytes.readUInt16LE(22)).toBe(1);
  const out = new Int16Array((bytes.length - 44) / 2);
  for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(44 + 2 * i);
  return out;
}

function worst(actual, expected, keep = () => true) {
  expect(actual.length, "sample count").toBe(expected.length);
  let max = 0;
  for (let i = 0; i < actual.length; i++) if (keep(i)) max = Math.max(max, Math.abs(actual[i] - expected[i]));
  return max;
}

function studioOf(page) {
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const get = name => studio.getByRole("button", { name, exact: true });
  const audio = studio.locator("audio");
  const settled = () => expect.poll(() => audio.evaluate(a =>
    a.currentSrc === a.src && a.readyState >= 2 && !a.seeking,
  )).toBe(true);
  const time = () => audio.evaluate(a => a.currentTime);
  // The 20 ms the person hears at a moment, read from the track now loaded.
  const heard = at => audio.evaluate(async (a, [at, rate]) => {
    const view = new DataView(await (await fetch(a.currentSrc)).arrayBuffer());
    const count = (view.byteLength - 44) / 2;
    const start = Math.min(Math.round(at * rate), count - rate / 50);
    const window = [];
    for (let i = 0; i < rate / 50; i++) window.push(view.getInt16(44 + 2 * (start + i), true));
    return { src: a.currentSrc, paused: a.paused, window };
  }, [at, RATE]);
  const playing = () => audio.evaluate(async a => {
    const bytes = new Uint8Array(await (await fetch(a.currentSrc)).arrayBuffer());
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
  });
  return { studio, get, audio, settled, time, heard, playing };
}

// Cleaned must be the original at half level on the same sample clock.
function sameMoment(cleaned, original) {
  let energy = 0, slip = 0;
  for (let i = 0; i < original.length; i++) {
    energy += original[i] ** 2;
    slip = Math.max(slip, Math.abs(2 * cleaned[i] - original[i]));
  }
  expect(Math.sqrt(energy / original.length), "audible window").toBeGreaterThan(1000);
  expect(slip, "Original and Cleaned differ at the same moment").toBeLessThanOrEqual(2);
}

async function digest(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))];
}

test("@clean-audio switching Original and Cleaned keeps the heard moment and each save holds the selected samples", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get, audio, settled, time, heard, playing } = studioOf(page);
  const source = recording(8, 0x5eed);
  await studio.locator('input[type="file"]').setInputFiles({ name: "kitchen-interview.wav", mimeType: "audio/wav", buffer: source.buffer });
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(get("Original")).toHaveAttribute("aria-pressed", "false");
  await expect(get("Save clean WAV")).toBeEnabled();
  await settled();
  expect(await audio.evaluate(a => a.duration)).toBeCloseTo(8, 2);

  // Stop at an uneven moment so frame and second boundaries cannot line up by luck.
  const seek = studio.getByRole("slider", { name: "Seek playback" });
  for (const key of ["PageUp", "PageUp", "PageUp", ...Array(7).fill("ArrowUp")]) await seek.press(key);
  await settled();
  const moment = await time();
  expect(moment).toBeCloseTo(8 * 0.307, 2);
  const cleaned = await heard(moment);
  expect(cleaned.paused).toBe(true);

  // Paused: a click, the arrow keys and a quick double switch all keep the moment.
  await get("Original").click();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "false");
  await expect(get("Save original WAV")).toBeVisible();
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  const original = await heard(moment);
  expect(original.src).not.toBe(cleaned.src);
  expect(original.paused).toBe(true);
  sameMoment(cleaned.window, original.window);

  await page.keyboard.press("ArrowRight");
  await expect(get("Cleaned")).toBeFocused();
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Save clean WAV")).toBeVisible();
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect((await heard(moment)).src).toBe(cleaned.src);
  await page.keyboard.press("ArrowLeft");
  await expect(get("Original")).toBeFocused();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect((await heard(moment)).src).toBe(original.src);

  await get("Cleaned").click();
  await get("Original").click();
  await get("Cleaned").click();
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true");
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect((await heard(moment)).src).toBe(cleaned.src);

  // Playing: the switch continues from where the listener was, not from the start
  // and not ahead of the clock, and the samples there are the same moment.
  await get("Play").click();
  await expect.poll(time).toBeGreaterThan(moment + 0.2);
  for (const name of ["Original", "Cleaned"]) {
    const before = await time();
    const start = Date.now();
    await get(name).click();
    await expect(get(name)).toHaveAttribute("aria-pressed", "true");
    await settled();
    const after = await time();
    expect(after).toBeGreaterThanOrEqual(before - 0.05);
    expect(after - before).toBeLessThan((Date.now() - start) / 1000 + 0.1);
    const now = await heard(after);
    expect(now.paused).toBe(false);
    expect(now.src).toBe(name === "Original" ? original.src : cleaned.src);
    const other = await audio.evaluate(async (a, [src, at, rate]) => {
      const view = new DataView(await (await fetch(src)).arrayBuffer());
      const start = Math.round(at * rate), window = [];
      for (let i = 0; i < rate / 50; i++) window.push(view.getInt16(44 + 2 * (start + i), true));
      return window;
    }, [name === "Original" ? cleaned.src : original.src, after, RATE]);
    if (name === "Original") sameMoment(other, now.window);
    else sameMoment(now.window, other);
    await expect.poll(time).toBeGreaterThan(after + 0.1);
  }
  await get("Pause").click();
  await expect(get("Play")).toBeVisible();

  // Each save holds the version that is selected and playing, at full length.
  await get("Original").click();
  await settled();
  const originalBytes = await download(page, get("Save original WAV"), /^original\.wav$/);
  expect(wav(originalBytes)).toBeCloseTo(8, 3);
  expect(await digest(originalBytes)).toEqual(await playing());
  const originalSamples = pcm(originalBytes);
  expect(worst(originalSamples, Array.from(source.samples, s => exported(s, 1)))).toBeLessThanOrEqual(1);

  await get("Cleaned").click();
  await expect(get("Save original WAV")).toHaveCount(0);
  await settled();
  const cleanBytes = await download(page, get("Save clean WAV"), /^clean\.wav$/);
  expect(wav(cleanBytes)).toBeCloseTo(8, 3);
  expect(await digest(cleanBytes)).toEqual(await playing());
  const cleanSamples = pcm(cleanBytes);
  expect(worst(cleanSamples, Array.from(source.samples, s => exported(s, 0.5)))).toBeLessThanOrEqual(1);
  expect(await time(), "saving keeps the listener's place").toBeGreaterThan(moment);
});

test("@clean-audio a sample result survives a stray file, and Start over cleans the new file from the beginning", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get, settled, time, playing } = studioOf(page);
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/street.m4a");
  await get("Try a sample").click();
  expect((await fetched).status()).toBe(200);
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  const length = await page.evaluate(async rate => {
    const ctx = new OfflineAudioContext(1, 1, rate);
    return (await ctx.decodeAudioData(await (await fetch("/examples/street.m4a")).arrayBuffer())).length;
  }, RATE);
  expect(length).toBeGreaterThan(RATE);

  const clean = pcm(await download(page, get("Save clean WAV"), /^clean\.wav$/));
  await get("Original").click();
  await settled();
  const originalBytes = await download(page, get("Save original WAV"), /^original\.wav$/);
  const original = pcm(originalBytes);
  expect(original.length, "the original keeps its length").toBe(length);
  expect(clean.length, "cleaning keeps the length").toBe(length);
  // Same clock, half level. Skip samples the original clips at full scale.
  expect(worst(Array.from(clean, s => 2 * s), original, i => Math.abs(original[i]) < 32000)).toBeLessThanOrEqual(2);

  // A file chosen over a finished result must not replace it silently.
  const next = recording(2.5, 0xc1ea);
  const pick = studio.locator('input[type="file"]');
  await pick.setInputFiles({ name: "porch-call.wav", mimeType: "audio/wav", buffer: next.buffer });
  await expect(studio.getByRole("status").filter({ hasText: "Start over" })).toBeVisible();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Save original WAV")).toBeVisible();
  expect(await digest(originalBytes)).toEqual(await playing());

  // After Start over, the new file opens on Cleaned at 0:00 and saves only its own samples.
  await get("Start over").click();
  await expect(get("Try a sample")).toBeVisible();
  await pick.setInputFiles({ name: "porch-call.wav", mimeType: "audio/wav", buffer: next.buffer });
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(get("Original")).toHaveAttribute("aria-pressed", "false");
  await expect(studio.locator(".filename")).toHaveText("porch-call.wav");
  await settled();
  expect(await time()).toBe(0);
  const replaced = pcm(await download(page, get("Save clean WAV"), /^clean\.wav$/));
  expect(worst(replaced, Array.from(next.samples, s => exported(s, 0.5)))).toBeLessThanOrEqual(1);
  await get("Original").click();
  await settled();
  const replacedOriginal = pcm(await download(page, get("Save original WAV"), /^original\.wav$/));
  expect(worst(replacedOriginal, Array.from(next.samples, s => exported(s, 1)))).toBeLessThanOrEqual(1);
});

test("@clean-audio a silent result warns before export and the warning clears on reset", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get } = studioOf(page);
  const { buffer } = recording(1, 13);
  buffer.fill(0, 44);
  await studio.locator("input[type=file]").setInputFiles({ name: "quiet.wav", mimeType: "audio/wav", buffer });
  const warning = studio.getByText(/cleaned track sounds silent/);
  await expect(warning).toBeVisible();
  await get("Original").click();
  await expect(get("Save original WAV")).toBeVisible();
  await get("Start over").click();
  await expect(warning).toBeHidden();
  await expect(get("Choose file")).toBeFocused();
});
