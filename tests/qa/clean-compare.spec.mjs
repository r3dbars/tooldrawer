import { originalWav, previewDigest } from "./clean-preview.mjs";
import { test, expect, download, wav } from "./fixture.mjs";
import { standInRnnoise } from "./rnnoise-stand-in.mjs";
import { writeFile } from "node:fs/promises";
import { wavFile } from "./helpers/audio.mjs";

// Clean Audio is a comparison. Someone stops at a moment, switches between
// Original and Cleaned to hear the same words both ways, then saves the
// cleaned one, whichever is playing. A stand-in noise model halves every sample and keeps
// RNNoise's two-frame delay, so every exported sample has a known value and a
// timeline slip of a single 10 ms frame fails. The real model is covered by
// craft-clean.spec.mjs and field/clean.spec.mjs.

const RATE = 48000;
const FRAME = 480;

// voice: an optional expression of the call number that gives the voice
// probability RNNoise returns for that input frame. Without it, none.
async function standInModel(page, voice = "() => undefined") {
  await standInRnnoise(page, `export const Rnnoise = { load: async () => ({
      frameSize: ${FRAME},
      createDenoiseState() {
        let held = new Float32Array(${FRAME}), delayed = held, call = 0;
        return {
          processFrame(frame) {
            const next = frame.map(v => v * 0.5);
            frame.set(delayed);
            delayed = held;
            held = next;
            return (${voice})(call++);
          },
          destroy() { window.denoised = (window.denoised || 0) + 1; },
        };
      },
    }) };`);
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
  return { samples, buffer: wavFile(samples, RATE) };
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
  // Until Original is chosen, the preview is the cleaned WAV alone.
  const heard = (at, channel) => audio.evaluate(async (a, [at, rate, channel]) => {
    const view = new DataView(await (await fetch(a.currentSrc)).arrayBuffer());
    const stride = 2 * view.getUint16(22, true);
    if (channel * 2 >= stride) throw Error("Channel " + channel + " is not in this preview");
    const count = (view.byteLength - 44) / stride;
    const start = Math.min(Math.round(at * rate), count - rate / 50);
    const window = [];
    for (let i = 0; i < rate / 50; i++) window.push(view.getInt16(44 + stride * (start + i) + 2 * channel, true));
    return { src: a.currentSrc, paused: a.paused, window };
  }, [at, RATE, channel]);
  return { studio, get, audio, settled, time, heard };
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

test("@clean-audio switching Original and Cleaned keeps the heard moment and Save always holds the cleaned samples", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get, audio, settled, time, heard } = studioOf(page);
  const source = recording(8, 0x5eed);
  await studio.locator('input[type="file"]').setInputFiles({ name: "kitchen-interview.wav", mimeType: "audio/wav", buffer: source.buffer });
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(get("Original")).toHaveAttribute("aria-pressed", "false");
  await expect(get("Save clean WAV")).toBeEnabled();
  // Focus was on the page body, so it lands on Play once the result is usable.
  await expect(get("Play")).toBeFocused();
  await settled();
  expect(await audio.evaluate(a => a.duration)).toBeCloseTo(8, 2);

  // Stop at an uneven moment so frame and second boundaries cannot line up by luck.
  const seek = studio.getByRole("slider", { name: "Seek playback" });
  await seek.fill("307");
  await settled();
  const moment = await time();
  expect(moment).toBeCloseTo(8 * 0.307, 2);
  const cleaned = await heard(moment, 0);
  expect(cleaned.paused).toBe(true);

  // Paused: a click, the arrow keys and a quick double switch all keep the moment.
  // The first Original builds the shared preview that every later switch keeps.
  await get("Original").click();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "false");
  await expect(get("Save clean WAV")).toBeVisible();
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  const original = await heard(moment, 1);
  const pair = original.src;
  expect(pair).not.toBe(cleaned.src);
  expect(original.paused).toBe(true);
  sameMoment(cleaned.window, original.window);
  sameMoment((await heard(moment, 0)).window, original.window);

  await page.keyboard.press("ArrowRight");
  await expect(get("Cleaned")).toBeFocused();
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Save clean WAV")).toBeVisible();
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect(await audio.evaluate(a => a.currentSrc)).toBe(pair);
  await page.keyboard.press("ArrowLeft");
  await expect(get("Original")).toBeFocused();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect(await audio.evaluate(a => a.currentSrc)).toBe(pair);

  await get("Cleaned").click();
  await get("Original").click();
  await get("Cleaned").click();
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true");
  await settled();
  expect(await time()).toBeCloseTo(moment, 2);
  expect(await audio.evaluate(a => a.currentSrc)).toBe(pair);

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
    expect(await audio.evaluate(a => a.paused)).toBe(false);
    expect(await audio.evaluate(a => a.currentSrc)).toBe(pair);
    sameMoment((await heard(after, 0)).window, (await heard(after, 1)).window);
    await expect.poll(time).toBeGreaterThan(after + 0.1);
  }
  await get("Pause").click();
  await expect(get("Play")).toBeVisible();

  // Original plays the whole recording as it was. Save still keeps the cleaned one.
  await get("Original").click();
  await settled();
  const originalSamples = pcm(await originalWav(audio));
  expect(worst(originalSamples, Array.from(source.samples, s => exported(s, 1)))).toBeLessThanOrEqual(1);

  const cleanBytes = await download(page, get("Save clean WAV"), /-clean\.wav$/);
  expect(wav(cleanBytes)).toBeCloseTo(8, 3);
  expect(await digest(cleanBytes.subarray(44))).toEqual(await previewDigest(audio, "clean"));
  const cleanSamples = pcm(cleanBytes);
  expect(worst(cleanSamples, Array.from(source.samples, s => exported(s, 0.5)))).toBeLessThanOrEqual(1);
  await expect(get("Original"), "saving changes nothing that plays").toHaveAttribute("aria-pressed", "true");
  expect(await time(), "saving keeps the listener's place").toBeGreaterThan(moment);
});

test("@clean-audio a stereo recording stays stereo when cleaned, shortened and saved", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get, audio, settled } = studioOf(page);
  // Two people, one on each side, with a three second gap after the second second.
  const sides = [recording(8, 0x1eff).samples, recording(8, 0x916).samples.map((v, i, all) => all[all.length - 1 - i] / 2)];
  const both = new Int16Array(2 * sides[0].length);
  sides.forEach((side, c) => {
    side.fill(0, 2 * RATE, 5 * RATE);
    side.forEach((v, i) => { both[2 * i + c] = v; });
  });
  const buffer = wavFile(both, RATE);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(RATE * 4, 28);
  buffer.writeUInt16LE(4, 32);
  const split = bytes => {
    expect(bytes.readUInt16LE(22), "channels").toBe(2);
    expect(bytes.readUInt32LE(24)).toBe(RATE);
    return [0, 1].map(c => Int16Array.from({ length: (bytes.length - 44) / 4 }, (_, i) => bytes.readInt16LE(44 + 4 * i + 2 * c)));
  };
  await studio.locator('input[type="file"]').setInputFiles({ name: "two-guests.wav", mimeType: "audio/wav", buffer });
  const saved = split(await download(page, get("Save clean WAV"), /-clean\.wav$/));
  sides.forEach((side, c) => expect(worst(saved[c], Array.from(side, s => exported(s, 0.5))), "side " + c).toBeLessThanOrEqual(1));
  await get("Original").click();
  await settled();
  const heard = split(Buffer.from(await audio.evaluate(async a =>
    new Uint8Array(await (await fetch(a.currentSrc)).arrayBuffer()).toBase64()), "base64"));
  sides.forEach((side, c) => expect(worst(heard[c], side), "original side " + c).toBeLessThanOrEqual(1));
  await get("Shorten pauses").click();
  await expect(get("Shortened")).toHaveAttribute("aria-pressed", "true");
  const short = split(await download(page, get("Save shortened WAV"), /-shortened\.wav$/));
  expect(short[0].length).toBeLessThan(6.5 * RATE);
  // The talk on either side of the gap is untouched, on both sides.
  for (const c of [0, 1]) {
    expect(short[c].subarray(0, 1.9 * RATE)).toEqual(saved[c].subarray(0, 1.9 * RATE));
    expect(short[c].subarray(-2.9 * RATE)).toEqual(saved[c].subarray(-2.9 * RATE));
  }
});

test("@clean-audio a saved result makes way for a new file, an unsaved one asks first", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get, settled, time, audio } = studioOf(page);
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/street.m4a");
  await get("Try a sample").click();
  expect((await fetched).status()).toBe(200);
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  const length = await page.evaluate(async rate => {
    const ctx = new OfflineAudioContext(1, 1, rate);
    return (await ctx.decodeAudioData(await (await fetch("/examples/street.m4a")).arrayBuffer())).length;
  }, RATE);
  expect(length).toBeGreaterThan(RATE);

  const clean = pcm(await download(page, get("Save clean WAV"), /-clean\.wav$/));
  await get("Original").click();
  await settled();
  const original = pcm(await originalWav(audio));
  expect(original.length, "the original keeps its length").toBe(length);
  expect(clean.length, "cleaning keeps the length").toBe(length);
  // Same clock, half level. Skip samples the original clips at full scale.
  expect(worst(Array.from(clean, s => 2 * s), original, i => Math.abs(original[i]) < 32000)).toBeLessThanOrEqual(2);

  // The sample is one press away, so nothing is asked.
  await get("Start over").click();
  await expect(get("Try a sample")).toBeVisible();
  const pick = studio.locator('input[type="file"]');
  await pick.setInputFiles({ name: "door-chime.wav", mimeType: "audio/wav", buffer: recording(1, 0xbe11).buffer });
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await get("Original").click();
  await settled();
  const kept = await previewDigest(audio, "original");

  // A file chosen over a finished, unsaved result must not replace it silently.
  const next = recording(2.5, 0xc1ea);
  const stray = { name: "porch-call.wav", mimeType: "audio/wav", buffer: next.buffer };
  await pick.setInputFiles(stray);
  const ask = page.getByRole("dialog", { name: "Replace recording" });
  await expect(ask).toContainText("Replace this recording?");
  await ask.getByRole("button", { name: "Keep this one" }).click();
  await expect(ask).toHaveCount(0);
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  await expect(get("Save clean WAV")).toBeVisible();
  await expect(studio.locator(".filename")).toHaveText("door-chime.wav");
  expect(kept).toEqual(await previewDigest(audio, "original"));

  // Neither must Start over.
  await get("Start over").click();
  const over = page.getByRole("dialog", { name: "Start over" });
  await expect(over).toContainText("lose this recording?");
  await over.getByRole("button", { name: "Keep this one" }).click();
  await expect(get("Save clean WAV")).toBeVisible();

  // After Start over, the new file opens on Cleaned at 0:00 and saves only its own samples.
  await get("Start over").click();
  await over.getByRole("button", { name: "Start over" }).click();
  await expect(get("Try a sample")).toBeVisible();
  await pick.setInputFiles(stray);
  await expect(get("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 60_000 });
  await expect(get("Original")).toHaveAttribute("aria-pressed", "false");
  await expect(studio.locator(".filename")).toHaveText("porch-call.wav");
  await settled();
  expect(await time()).toBe(0);
  const replaced = pcm(await download(page, get("Save clean WAV"), /-clean\.wav$/));
  expect(worst(replaced, Array.from(next.samples, s => exported(s, 0.5)))).toBeLessThanOrEqual(1);
  await get("Original").click();
  await settled();
  const replacedOriginal = pcm(await originalWav(audio));
  expect(worst(replacedOriginal, Array.from(next.samples, s => exported(s, 1)))).toBeLessThanOrEqual(1);
});

test("@clean-audio a finished result leaves keyboard focus where the person put it", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get } = studioOf(page);
  const home = page.getByRole("link", { name: "ToolDrawer home" });
  await home.focus();
  await studio.locator('input[type="file"]').setInputFiles({ name: "hallway-note.wav", mimeType: "audio/wav", buffer: recording(1, 7).buffer });
  await expect(get("Save clean WAV")).toBeEnabled({ timeout: 60_000 });
  // The run is over once nothing in the studio is inert.
  await expect(get("Play")).toBeVisible();
  await expect(studio.locator("[inert]")).toHaveCount(0);
  await expect(home).toBeFocused();
  await expect(get("Play")).not.toBeFocused();
});

test("@clean-audio a background panel finishing its sample leaves focus in the parent", async ({ page }) => {
  await standInModel(page);
  await page.route("/focus-host", route => route.fulfill({
    contentType: "text/html",
    body: '<input aria-label="Search"><iframe src="/clean-audio"></iframe>',
  }));
  await page.goto("/focus-host");
  const search = page.getByRole("textbox", { name: "Search" });
  await search.focus();
  const { studio, get } = studioOf(page.frameLocator("iframe"));
  await studio.locator('input[type="file"]').setInputFiles({ name: "note.wav", mimeType: "audio/wav", buffer: recording(1, 7).buffer });
  await expect(get("Save clean WAV")).toBeEnabled({ timeout: 60_000 });
  await expect(studio.locator("[inert]")).toHaveCount(0);
  await expect(search).toBeFocused();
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
  await expect(get("Save clean WAV")).toBeVisible();
  await get("Start over").click();
  await expect(warning).toBeHidden();
  await expect(get("Choose a recording")).toBeFocused();
});

test("@clean-audio under a voice the cleaned WAV filters the added original, and pauses stay as cleaned", async ({ page }) => {
  // RNNoise hears a voice in the first second of input frames only.
  await standInModel(page, `call => call < ${RATE / FRAME} ? 0.9 : 0.1`);
  await page.goto("/clean-audio");
  const { studio, get } = studioOf(page);
  const { samples, buffer } = recording(3, 21);
  await studio.locator("input[type=file]").setInputFiles({ name: "voice.wav", mimeType: "audio/wav", buffer });
  const cleaned = pcm(await download(page, get("Save clean WAV"), /-clean\.wav$/));
  // The model's two-frame delay is undone, so input frame 2 is output frame 0: the voice
  // covers output frames 0 to 97. Its first frame glides in from silence.
  const fadedOut = i => i >= 2 * RATE;
  expect(worst(cleaned, Array.from(samples, s => exported(s, 0.5)), fadedOut), "half the input only").toBeLessThanOrEqual(1);
  // Every sample: each frame glides from the last frame's level to its own, and after the
  // voice the level falls by a tenth per frame. A frame early or late fails here.
  const level = k => k < 0 ? 0 : k < RATE / FRAME - 2 ? 1 : 0.9 ** (k - (RATE / FRAME - 3));
  const decay = Math.exp(-2 * Math.PI * 350 / RATE);
  let high = 0;
  const expected = Array.from(samples, (s, i) => {
    const k = Math.floor(i / FRAME), from = level(k - 1);
    high = decay * (high + s - (samples[i - 1] ?? 0));
    return exported(s * 0.5 + high * 0.1 * (from + ((level(k) - from) * (i - k * FRAME + 1)) / FRAME), 1);
  });
  expect(worst(cleaned, expected), "every sample").toBeLessThanOrEqual(1);
});

test("@clean-audio @keyboard a sample started from the keyboard lands on Play, not the page", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get } = studioOf(page);
  await get("Try a sample").focus();
  await page.keyboard.press("Enter");
  await expect(get("Original")).toBeVisible();
  // The sample key disappears with the intake, so the shell moves focus to the result's Play.
  await expect(studio.getByRole("button", { name: "Play" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(get("Save clean WAV")).toBeFocused();
});

test("@clean-audio rapid comparisons change the audible mix without interrupting the clock", async ({ page }) => {
  await standInModel(page);
  // Tap the two gain outputs without changing the graph that reaches the speakers.
  await page.addInitScript(() => {
    const split = AudioContext.prototype.createChannelSplitter;
    AudioContext.prototype.createChannelSplitter = function (...args) {
      const splitter = split.apply(this, args);
      const meter = window.previewMeter = this.createAnalyser();
      const connect = splitter.connect.bind(splitter);
      splitter.connect = (node, ...ports) => {
        node.connect(meter);
        return connect(node, ...ports);
      };
      return splitter;
    };
  });
  await page.goto("/clean-audio");
  const { studio, get, audio } = studioOf(page);
  const { buffer } = recording(12, 42);
  await studio.locator("input[type=file]").setInputFiles({ name: "rapid.wav", mimeType: "audio/wav", buffer });
  // The first Original builds the mixer. Later switches only change its gains.
  await get("Original").click();
  await get("Cleaned").click();
  await get("Play").click();
  const level = () => page.evaluate(() => {
    const data = new Float32Array(window.previewMeter.fftSize);
    window.previewMeter.getFloatTimeDomainData(data);
    return Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0) / data.length);
  });
  // The fixture is a steady tone. The test cleaner halves its amplitude.
  await expect.poll(level).toBeCloseTo(0.107, 2);
  await audio.evaluate(a => {
    window.breaks = [];
    for (const e of ["loadstart", "emptied", "waiting", "pause", "seeking", "stalled"])
      a.addEventListener(e, () => window.breaks.push(e));
  });
  await get("Original").click();
  await expect.poll(level).toBeCloseTo(0.214, 2);
  await get("Cleaned").click();
  await expect.poll(level).toBeCloseTo(0.107, 2);
  const result = await audio.evaluate(async a => {
    const buttons = a.closest(".studio").querySelectorAll('[aria-label="Compare recordings"] button');
    const start = a.currentTime, wall = performance.now();
    let previous = start;
    for (let i = 0; i < 12; i++) {
      buttons[i % 2].click();
      await new Promise(resolve => setTimeout(resolve, 70));
      if (a.currentTime < previous) window.breaks.push("backwards");
      previous = a.currentTime;
    }
    return { breaks: window.breaks, played: a.currentTime - start, elapsed: (performance.now() - wall) / 1000 };
  });
  expect(result.breaks).toEqual([]);
  expect(Math.abs(result.played - result.elapsed)).toBeLessThan(0.12);
  await expect.poll(level).toBeCloseTo(0.107, 2);
  await get("Pause").click();
  const state = () => page.evaluate(() => window.previewMeter.context.state);
  await expect.poll(state).toBe("suspended");
  await get("Original").click();
  await get("Play").click();
  await expect.poll(level).toBeCloseTo(0.214, 2);
  await get("Start over").click();
  await page.getByRole("dialog", { name: "Start over" }).getByRole("button", { name: "Start over" }).click();
  await expect.poll(state).toBe("closed");
});

test("@clean-audio a native-only host can still compare, and saves the cleaned one from either", async ({ page }) => {
  await standInModel(page);
  await page.addInitScript(() => { window.AudioContext = undefined; });
  await page.goto("/clean-audio");
  const { studio, get, audio, settled, time } = studioOf(page);
  const { buffer } = recording(4, 9);
  await studio.locator("input[type=file]").setInputFiles({ name: "native.wav", mimeType: "audio/wav", buffer });
  await get("Play").click();
  await expect.poll(time).toBeGreaterThan(0.3);
  await get("Pause").click();
  const at = await time();
  const saves = [], heard = [];
  for (const name of ["Original", "Cleaned"]) {
    await get(name).click();
    await settled();
    expect(await time()).toBeCloseTo(at, 2);
    saves.push(await digest(await download(page, get("Save clean WAV"), /-clean\.wav$/)));
    // A second press within two seconds of a save is ignored.
    await expect(studio.locator("[data-saved]")).toHaveCount(0);
    heard.push(await audio.evaluate(async a =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", await (await fetch(a.src)).arrayBuffer()))]));
  }
  expect(saves).toEqual([heard[1], heard[1]]);
  expect(heard[0]).not.toEqual(heard[1]);
});

test("@clean-audio the first Original while playing continues from the same moment", async ({ page }) => {
  await standInModel(page);
  await page.addInitScript(() => {
    const split = AudioContext.prototype.createChannelSplitter;
    AudioContext.prototype.createChannelSplitter = function (...args) {
      const splitter = split.apply(this, args);
      const meter = window.previewMeter = this.createAnalyser();
      const connect = splitter.connect.bind(splitter);
      splitter.connect = (node, ...ports) => {
        node.connect(meter);
        return connect(node, ...ports);
      };
      return splitter;
    };
  });
  await page.goto("/clean-audio");
  const { studio, get, audio, time } = studioOf(page);
  const { buffer } = recording(12, 7);
  await studio.locator("input[type=file]").setInputFiles({ name: "first-switch.wav", mimeType: "audio/wav", buffer });
  await get("Play").click();
  await expect.poll(time).toBeGreaterThan(1);
  // The comparison is built on this tap. Playback keeps going from the heard moment.
  await audio.evaluate(a => {
    const seek = a.closest(".playback").querySelector(".scrub");
    const positions = window.switchPositions = [];
    for (const type of ["emptied", "play", "loadedmetadata", "seeked"]) {
      a.addEventListener(type, () => positions.push({
        type, position: seek.valueAsNumber, time: seek.getAttribute("aria-valuetext"),
      }));
    }
  });
  const before = await time();
  await get("Original").click();
  await expect(get("Original")).toHaveAttribute("aria-pressed", "true");
  const level = () => page.evaluate(() => {
    const data = new Float32Array(window.previewMeter.fftSize);
    window.previewMeter.getFloatTimeDomainData(data);
    return Math.sqrt(data.reduce((sum, value) => sum + value ** 2, 0) / data.length);
  });
  await expect.poll(level).toBeCloseTo(0.214, 2);
  expect(await audio.evaluate(a => a.paused)).toBe(false);
  const after = await time();
  expect(after).toBeGreaterThanOrEqual(before - 0.05);
  expect(after - before).toBeLessThan(1.5);
  const positions = await page.evaluate(() => window.switchPositions);
  expect(positions.some(p => p.type === "loadedmetadata")).toBe(true);
  for (const entry of positions) {
    expect(entry.position, entry.type).toBeGreaterThan(0);
    expect(entry.time, entry.type).not.toBe("0:00 of 0:00");
  }
  await get("Cleaned").click();
  await expect.poll(level).toBeCloseTo(0.107, 2);
});

test("@clean-audio streaming preserves every sample through chunk boundaries and the final partial frame", async ({ page }) => {
  await standInModel(page);
  await page.goto("/clean-audio");
  const { studio, get } = studioOf(page);
  const { samples, buffer } = recording(41.003, 7281);
  // A file without duration metadata must take the bounded path even
  // when it would fit in memory. Keep the actual playback clock intact.
  await page.evaluate(() => {
    const duration = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "duration").get;
    Object.defineProperty(HTMLMediaElement.prototype, "duration", {
      configurable: true,
      get() { return this.preload === "metadata" ? Infinity : duration.call(this); },
    });
  });
  await studio.locator('input[type="file"]').setInputFiles({ name: "fictional-interview.wav", mimeType: "audio/wav", buffer });
  await expect(get("Cleaned")).toBeVisible();
  await expect(get("Shorten pauses")).toBeVisible();
  const clean = pcm(await download(page, get("Save clean WAV"), /-clean\.wav$/));
  expect(worst(clean, samples.map(s => exported(s, 0.5)))).toBeLessThanOrEqual(1);
});

// After the denoiser, a long recording still gets its voice mix and loudness
// passes. The page keeps taking input meanwhile, so someone can stop there.
for (const [name, stop] of [
  ["Cancel", async ({ get }) => {
    await get("Cancel").click();
    await expect(get("Cleaned")).toHaveCount(0);
    await expect(get(/ again$/)).toBeVisible();
    await expect(get("Start over")).toBeHidden();
  }],
  // Choosing a second recording replaces the job without pressing anything first.
  ["another recording", async () => {}],
]) {
  test(`@clean-audio ${name} while a long recording finishes leaves only the next result`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "The slower CPU needs Chrome's debugger");
    await standInModel(page, "() => 0.9");
    await page.goto("/clean-audio");
    const { studio, get, audio, settled } = studioOf(page);
    const first = recording(540, 0x5eed), second = recording(8, 0xcafe);
    const input = studio.locator('input[type="file"]');
    const cpu = await page.context().newCDPSession(page);
    await cpu.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    // Playwright sends large buffers through the page, so write this one to disk.
    const path = test.info().outputPath("fictional-council.wav");
    await writeFile(path, first.buffer);
    await input.setInputFiles(path);
    await page.waitForFunction(() => window.denoised === 1, null, { timeout: 120_000 });
    await expect(get("Cleaned")).toHaveCount(0);
    await stop({ get });
    await input.setInputFiles({ name: "kitchen-interview.wav", mimeType: "audio/wav", buffer: second.buffer });
    await cpu.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await expect(get("Cleaned")).toBeVisible({ timeout: 60_000 });
    await settled();
    // Long enough for the first job to have finished, had it carried on.
    await page.waitForTimeout(3000);
    expect(await audio.evaluate(a => a.duration)).toBeCloseTo(8, 2);
    await get("Original").click();
    await settled();
    const saved = pcm(await originalWav(audio));
    expect(worst(saved, second.samples)).toBeLessThanOrEqual(1);
  });
}
