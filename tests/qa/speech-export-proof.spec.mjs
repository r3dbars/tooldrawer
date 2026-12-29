import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test, expect, download, wav } from "./fixture.mjs";

const FIXTURES = {
  jfk: fileURLToPath(new URL("../../public/examples/jfk.wav", import.meta.url)),
  podcast: fileURLToPath(new URL("../../public/examples/podcast.mp3", import.meta.url)),
  podcastText: fileURLToPath(new URL("../../public/examples/podcast.txt", import.meta.url)),
  street: fileURLToPath(new URL("../../public/examples/street.m4a", import.meta.url)),
};

const CLEAN_RATE = 48_000;


function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function normalizeWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\[\d+:\d+\]/g, " ")
    .replace(/[^a-z0-9']+/g, " ")
    .trim();
}

function countWords(text) {
  const cleaned = String(text || "").replace(/\[\d+:\d+\]/g, " ").trim();
  return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
}

// Analyze a mono 16-bit PCM RIFF/WAVE export for length, signal level, DC offset,
// active frames, quiet noise floor and hard clipping.
function analyzeWav(bytes, expectedRate) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44) throw new Error("WAV export is too short");
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Invalid RIFF/WAVE header");
  }
  const riffSize = bytes.readUInt32LE(4);
  if (riffSize !== bytes.length - 8) throw new Error(`RIFF size mismatch: ${riffSize} vs ${bytes.length - 8}`);
  const audioFormat = bytes.readUInt16LE(20);
  const channels = bytes.readUInt16LE(22);
  const sampleRate = bytes.readUInt32LE(24);
  const byteRate = bytes.readUInt32LE(28);
  const blockAlign = bytes.readUInt16LE(32);
  const bitsPerSample = bytes.readUInt16LE(34);
  if (audioFormat !== 1 || bitsPerSample !== 16) {
    throw new Error(`Expected 16-bit PCM WAV, got format=${audioFormat} bits=${bitsPerSample}`);
  }
  if (channels !== 1) throw new Error(`Expected mono WAV, got ${channels} channels`);
  if (expectedRate && sampleRate !== expectedRate) {
    throw new Error(`Expected ${expectedRate} Hz WAV, got ${sampleRate} Hz`);
  }
  if (byteRate !== sampleRate * channels * 2 || blockAlign !== channels * 2) {
    throw new Error(`Inconsistent WAV byteRate=${byteRate} blockAlign=${blockAlign}`);
  }
  let at = 12;
  while (at + 8 <= bytes.length && bytes.toString("ascii", at, at + 4) !== "data") {
    at += 8 + bytes.readUInt32LE(at + 4);
  }
  if (at + 8 > bytes.length || bytes.toString("ascii", at, at + 4) !== "data") {
    throw new Error("WAV data chunk missing");
  }
  const dataBytes = bytes.readUInt32LE(at + 4);
  const dataStart = at + 8;
  if (dataStart + dataBytes !== bytes.length || dataBytes % 2 !== 0) {
    throw new Error(`WAV data length mismatch: ${dataBytes} bytes at offset ${dataStart} in ${bytes.length}`);
  }
  const sampleCount = dataBytes / 2;
  const samples = new Int16Array(sampleCount);
  let sumSq = 0;
  let sum = 0;
  let peakInt = 0;
  let clippedSamples = 0;
  let clipRun = 0;
  let maxClipRun = 0;
  for (let i = 0; i < sampleCount; i++) {
    const s = bytes.readInt16LE(dataStart + i * 2);
    samples[i] = s;
    const f = s / 32768;
    sum += f;
    sumSq += f * f;
    const abs = Math.abs(s);
    if (abs > peakInt) peakInt = abs;
    if (abs >= 32767) {
      clippedSamples++;
      clipRun++;
      if (clipRun > maxClipRun) maxClipRun = clipRun;
    } else {
      clipRun = 0;
    }
  }
  const frameLen = Math.max(1, Math.round(sampleRate * 0.02));
  const frameRms = [];
  for (let start = 0; start + frameLen <= sampleCount; start += frameLen) {
    let fSq = 0;
    for (let j = 0; j < frameLen; j++) {
      const f = samples[start + j] / 32768;
      fSq += f * f;
    }
    frameRms.push(Math.sqrt(fSq / frameLen));
  }
  const activeFrames = frameRms.filter(r => r > 0.01).length;
  return {
    sampleRate,
    channels,
    sampleCount,
    durationSec: sampleCount / sampleRate,
    rms: sampleCount ? Math.sqrt(sumSq / sampleCount) : 0,
    peak: peakInt / 32768,
    dcOffset: sampleCount ? sum / sampleCount : 0,
    clippedSamples,
    clipRatio: sampleCount ? clippedSamples / sampleCount : 1,
    maxClipRun,
    activeFrameRatio: frameRms.length ? activeFrames / frameRms.length : 0,
    frameRms,
    sha256: sha256Hex(bytes),
    samples,
  };
}

function lagCorrelation(a, b, lag) {
  const start = Math.max(0, -lag);
  const end = Math.min(a.length, b.length - lag);
  if (end - start < 480) throw new Error("Audio too short for lag correlation");
  let dot = 0;
  let a2 = 0;
  let b2 = 0;
  for (let i = start; i < end; i++) {
    const x = a[i];
    const y = b[i + lag];
    dot += x * y;
    a2 += x * x;
    b2 += y * y;
  }
  return a2 > 0 && b2 > 0 ? dot / Math.sqrt(a2 * b2) : 0;
}

function assertWavExport(bytes, opts) {
  const stats = analyzeWav(bytes, opts.expectedRate);
  if (opts.expectedSampleCount != null && stats.sampleCount !== opts.expectedSampleCount) {
    throw new Error(`Sample count mismatch: got ${stats.sampleCount}, expected ${opts.expectedSampleCount}`);
  }
  if (opts.expectedDurationSec != null) {
    const tol = opts.durationToleranceSec ?? 0.08;
    if (Math.abs(stats.durationSec - opts.expectedDurationSec) > tol) {
      throw new Error(`Decoded duration mismatch: got ${stats.durationSec.toFixed(3)}s, expected ${opts.expectedDurationSec.toFixed(3)}s ± ${tol}s`);
    }
  }
  const minRms = opts.minRms ?? 0.01;
  const minPeak = opts.minPeak ?? 0.08;
  const minActive = opts.minActiveFrameRatio ?? 0.2;
  if (stats.rms < minRms || stats.peak < minPeak || stats.activeFrameRatio < minActive) {
    throw new Error(`Silent or near-silent WAV output: rms=${stats.rms.toFixed(4)} peak=${stats.peak.toFixed(4)} active=${stats.activeFrameRatio.toFixed(3)}`);
  }
  if (Math.abs(stats.dcOffset) > 0.02) {
    throw new Error(`Excessive DC offset in WAV output: ${stats.dcOffset.toFixed(4)}`);
  }
  const maxClipRatio = opts.maxClipRatio ?? 0.005;
  const maxClipRun = opts.maxClipRun ?? 16;
  if (stats.clipRatio > maxClipRatio || stats.maxClipRun > maxClipRun) {
    throw new Error(`Clipped WAV output: clipRatio=${stats.clipRatio.toFixed(5)} maxClipRun=${stats.maxClipRun}`);
  }
  return stats;
}

function assertCleanWavPair(cleanBytes, originalBytes, opts) {
  const clean = assertWavExport(cleanBytes, { expectedRate: CLEAN_RATE, ...opts });
  const original = assertWavExport(originalBytes, { expectedRate: CLEAN_RATE, ...opts });
  if (clean.sampleCount !== original.sampleCount) {
    throw new Error(`Cleaned sample count (${clean.sampleCount}) != original (${original.sampleCount})`);
  }
  if (clean.sha256 === original.sha256) {
    throw new Error("Cleaned WAV is byte-identical passthrough of original WAV");
  }
  const frame = original.sampleRate / 100; // 10 ms RNNoise frame
  const corr0 = lagCorrelation(original.samples, clean.samples, 0);
  const corrPlus = lagCorrelation(original.samples, clean.samples, frame);
  const corrMinus = lagCorrelation(original.samples, clean.samples, -frame);
  const minCorr = opts.minCorr ?? 0.7;
  const minMargin = opts.minLagMargin ?? 0.15;
  if (corr0 <= corrPlus + minMargin || corr0 <= corrMinus + minMargin) {
    throw new Error(
      `Timing alignment slip detected: corr(0)=${corr0.toFixed(3)}, corr(+10ms)=${corrPlus.toFixed(3)}, corr(-10ms)=${corrMinus.toFixed(3)}`,
    );
  }
  if (corr0 < minCorr) {
    throw new Error(`Low clean-vs-original correlation at lag 0: ${corr0.toFixed(3)} < ${minCorr}`);
  }
  if (opts.requireNoiseFloorDrop) {
    // Street has digital silence in both files. Measure the quietest 15% of
    // nonzero original frames and compare the same instants after cleanup.
    const audible = original.frameRms.map((_, i) => i)
      .filter(i => original.frameRms[i] > 0)
      .sort((a, b) => original.frameRms[a] - original.frameRms[b]);
    const quiet = audible.slice(0, Math.ceil(audible.length * 0.15));
    for (const track of [original, clean]) {
      track.noiseFloorRms = Math.sqrt(quiet.reduce((sum, i) => sum + track.frameRms[i] ** 2, 0) / quiet.length);
    }
    const maxRatio = opts.maxNoiseFloorRatio ?? 0.85;
    if (!(clean.noiseFloorRms < original.noiseFloorRms * maxRatio)) {
      throw new Error(
        `Noise floor was not reduced: clean=${clean.noiseFloorRms.toFixed(5)} vs original=${original.noiseFloorRms.toFixed(5)}`,
      );
    }
  }
  return { clean, original, corr0, corrPlus, corrMinus };
}

function assertTranscriptExport({ displayed, exported, copied, expectedPhrases, forbiddenPhrases = [], minWords }) {
  const shown = String(displayed || "").trim();
  const saved = String(exported || "");
  if (!shown || !saved.trim()) throw new Error("Empty transcript export");
  if (/no speech detected/i.test(shown) || /no speech detected/i.test(saved)) {
    throw new Error("Silent/no-speech transcript returned for speech fixture");
  }
  if (saved !== shown + "\n") {
    throw new Error("Exported TXT mismatch with displayed transcript");
  }
  if (copied != null && copied.trim() !== shown) {
    throw new Error("Copied clipboard text mismatch with displayed transcript");
  }
  if (/<\/?script|function\s*\(|=>|\b(?:const|import)\s/.test(shown)) {
    throw new Error("Unexpected code/HTML markup in transcript export");
  }
  const words = countWords(shown);
  if (words < minWords) throw new Error(`Transcript too short: ${words} words < ${minWords}`);
  const norm = normalizeWords(shown);
  let cursor = 0;
  for (const phrase of expectedPhrases) {
    const target = normalizeWords(phrase);
    const idx = norm.indexOf(target, cursor);
    if (idx === -1) {
      throw new Error(`Transcript missing expected phrase in order: "${phrase}" (got: "${norm.slice(0, 140)}")`);
    }
    cursor = idx + target.length;
  }
  for (const stale of forbiddenPhrases) {
    const target = normalizeWords(stale);
    if (norm.includes(target)) {
      throw new Error(`Transcript contains forbidden/stale phrase: "${stale}"`);
    }
  }
  return { words, normalized: norm };
}

async function decodeMediaMetrics(page, selector, targetRate) {
  return page.locator(selector).evaluate(async (el, rate) => {
    const bytes = await (await fetch(el.currentSrc || el.src)).arrayBuffer();
    const ctx = new OfflineAudioContext(1, 1, rate);
    const buf = await ctx.decodeAudioData(bytes);
    const ch0 = buf.getChannelData(0);
    let sumSq = 0;
    let sum = 0;
    let peak = 0;
    let clipped = 0;
    let clipRun = 0;
    let maxClipRun = 0;
    for (let i = 0; i < ch0.length; i++) {
      const s = ch0[i];
      sum += s;
      sumSq += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
      if (a >= 0.9999) {
        clipped++;
        clipRun++;
        if (clipRun > maxClipRun) maxClipRun = clipRun;
      } else {
        clipRun = 0;
      }
    }
    const frameLen = Math.max(1, Math.round(buf.sampleRate * 0.02));
    let active = 0;
    let totalFrames = 0;
    for (let start = 0; start + frameLen <= ch0.length; start += frameLen) {
      let fSq = 0;
      for (let j = 0; j < frameLen; j++) fSq += ch0[start + j] * ch0[start + j];
      totalFrames++;
      if (Math.sqrt(fSq / frameLen) > 0.01) active++;
    }
    return {
      sampleRate: buf.sampleRate,
      sampleCount: ch0.length,
      durationSec: buf.duration,
      rms: Math.sqrt(sumSq / ch0.length),
      peak,
      dcOffset: sum / ch0.length,
      clipped,
      clipRatio: clipped / ch0.length,
      maxClipRun,
      activeFrameRatio: totalFrames ? active / totalFrames : 0,
    };
  }, targetRate);
}

test("@transcribe @retry Speech to Text proves real export words, timing, decoded length, signal, clipping, retry and second saved file", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/transcribe");

  // 1. Real retry recovery: interrupt the first saved sample fetch, verify honest recovery, then retry.
  let sampleAttempts = 0;
  await page.route("**/examples/jfk.wav", route =>
    ++sampleAttempts === 1 ? route.abort("connectionreset") : route.continue(),
  );
  await page.locator("#tx-sampleBtn").click();
  await expect(page.locator("#tx-err")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("#tx-recovery")).toBeVisible();
  await expect(page.locator("#tx-result")).toBeHidden();
  expect(sampleAttempts).toBe(1);

  await page.locator("#tx-retry").click();
  const output = page.locator("#tx-output");
  await expect(output).toContainText(/my fellow americans/i, { timeout: 180_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-recovery")).toBeHidden();
  expect(sampleAttempts).toBe(2);

  // Verify exported TXT, clipboard copy, known words and metadata word count on saved fixture #1 (jfk.wav).
  const jfkShown = await output.innerText();
  await page.locator("#tx-copyBtn").click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(jfkShown);
  const jfkSaved = (await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/)).toString("utf8");
  const jfkCheck = assertTranscriptExport({
    displayed: jfkShown,
    exported: jfkSaved,
    copied: await page.evaluate(() => window.copied),
    expectedPhrases: ["my fellow americans", "ask not what your country can do for you", "ask what you can do for your country"],
    forbiddenPhrases: ["podcast", "closet", "studio"],
    minWords: 18,
  });
  await expect(page.locator("#tx-meta")).toHaveText(`Sample · ${jfkCheck.words} words`);

  // Verify review player timing, seeking, playback advance, decoded length, signal and clipping.
  const audio = page.locator("#tx-original");
  const seek = page.getByRole("slider", { name: "Recording position" });
  const clock = page.locator("#tx-listen span");
  await expect.poll(() => audio.evaluate(a => a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 0)).toBe(true);
  const jfkDuration = await audio.evaluate(a => a.duration);
  expect(Math.abs(jfkDuration - 11.0)).toBeLessThan(0.15);
  expect(Math.abs(Number(await seek.getAttribute("max")) - 11.0)).toBeLessThan(0.15);
  await expect(clock).toHaveText("0:00 / 0:11");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00 of 0:11");

  await seek.press("ArrowRight");
  await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(4.5);
  await expect(clock).toHaveText("0:05 / 0:11");
  const playBtn = page.locator("#tx-play");
  await playBtn.click();
  await expect(playBtn).toHaveAccessibleName("Pause recording");
  const beforePlay = await audio.evaluate(a => a.currentTime);
  await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(beforePlay + 0.15);
  await playBtn.click();
  await expect(playBtn).toHaveAccessibleName("Play recording");

  const jfkMedia = await decodeMediaMetrics(page, "#tx-original", 16_000);
  expect(jfkMedia.sampleCount).toBe(176_000);
  expect(Math.abs(jfkMedia.durationSec - 11.0)).toBeLessThan(0.05);
  expect(jfkMedia.rms).toBeGreaterThan(0.05);
  expect(jfkMedia.peak).toBeGreaterThan(0.2);
  expect(jfkMedia.activeFrameRatio).toBeGreaterThan(0.4);
  expect(jfkMedia.clipRatio).toBeLessThan(0.005);
  expect(jfkMedia.maxClipRun).toBeLessThan(16);

  // 2. Retry / replace with a second saved fixture (podcast.mp3): verify new words, timing, no stale output.
  await page.locator("#tx-file").setInputFiles(FIXTURES.podcast);
  await expect(page.locator("#tx-meta")).toHaveText(/^podcast\.mp3 · \d+ words$/, { timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();

  const podcastShown = await output.innerText();
  await page.locator("#tx-copyBtn").click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(podcastShown);
  const podcastSaved = (await download(page, page.locator("#tx-txtBtn"), /^podcast-transcript\.txt$/)).toString("utf8");
  const podcastCheck = assertTranscriptExport({
    displayed: podcastShown,
    exported: podcastSaved,
    copied: await page.evaluate(() => window.copied),
    expectedPhrases: ["started", "podcast", "closet", "studio"],
    forbiddenPhrases: ["americans", "country"],
    minWords: 8,
  });
  await expect(page.locator("#tx-meta")).toHaveText(`podcast.mp3 · ${podcastCheck.words} words`);

  await expect.poll(() => audio.evaluate(a => a.readyState >= 1 && Number.isFinite(a.duration) && a.duration < 6)).toBe(true);
  const podcastDuration = await audio.evaluate(a => a.duration);
  expect(Math.abs(podcastDuration - 4.575)).toBeLessThan(0.15);
  await expect(clock).toHaveText("0:00 / 0:04");

  const podcastMedia = await decodeMediaMetrics(page, "#tx-original", 24_000);
  expect(Math.abs(podcastMedia.durationSec - 4.575)).toBeLessThan(0.1);
  expect(podcastMedia.rms).toBeGreaterThan(0.02);
  expect(podcastMedia.peak).toBeGreaterThan(0.15);
  expect(podcastMedia.activeFrameRatio).toBeGreaterThan(0.3);
  expect(podcastMedia.clipRatio).toBeLessThan(0.005);
  expect(podcastMedia.maxClipRun).toBeLessThan(16);

  await test.info().attach("transcribe-export-proof.json", {
    contentType: "application/json",
    body: JSON.stringify({
      first: { file: "jfk.wav", words: jfkCheck.words, durationSec: jfkDuration, media: jfkMedia },
      second: { file: "podcast.mp3", words: podcastCheck.words, durationSec: podcastDuration, media: podcastMedia },
    }, null, 2),
  });
});

test("@clean-audio @transcribe @retry Clean Up Audio proves real WAV exports, decoded length, signal, clipping, timing alignment, known words, retry and second saved file", async ({ page }) => {
  test.setTimeout(360_000);
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const button = name => studio.getByRole("button", { name, exact: true });
  const audio = studio.locator("audio").first();
  const timecode = studio.locator(".timecode");
  const seek = studio.getByRole("slider", { name: "Seek playback" });
  const settled = () => expect.poll(() => audio.evaluate(a => a.currentSrc === a.src && a.readyState >= 2 && !a.seeking)).toBe(true);

  // 1. Retry recovery from a real non-audio saved fixture (podcast.txt) -> saved noisy speech fixture (street.m4a).
  await studio.locator('input[type="file"]').setInputFiles(FIXTURES.podcastText);
  await expect(studio.getByRole("status")).toContainText("No readable audio in ");
  await expect(studio.locator(".output")).toBeEmpty();
  await expect(button("Save clean WAV")).toBeHidden();
  await expect(button("Choose another")).toBeVisible();

  const retryChooser = page.waitForEvent("filechooser");
  await button("Choose another").click();
  await (await retryChooser).setFiles(FIXTURES.street);
  await expect(button("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 120_000 });
  await expect(studio.locator(".filename")).toHaveText("street.m4a");
  await expect(button("Save clean WAV")).toBeEnabled();
  await settled();

  // Check exact decoded 48 kHz length of street.m4a in Chrome and verify player timing + A/B switch alignment.
  const streetExpectedSamples = await page.evaluate(async rate => {
    const ctx = new OfflineAudioContext(1, 1, rate);
    return (await ctx.decodeAudioData(await (await fetch("/examples/street.m4a")).arrayBuffer())).length;
  }, CLEAN_RATE);
  const streetDuration = await audio.evaluate(a => a.duration);
  expect(Math.abs(streetDuration - streetExpectedSamples / CLEAN_RATE)).toBeLessThan(0.05);
  await expect(timecode).toHaveText("0:00 / 0:06");

  await seek.press("PageUp");
  await seek.press("PageUp");
  await settled();
  const seekMoment = await audio.evaluate(a => a.currentTime);
  expect(Math.abs(seekMoment - streetDuration * 0.2)).toBeLessThan(0.12);
  await expect(timecode).toHaveText("0:01 / 0:06");

  const streetCleanBytes = await download(page, button("Save clean WAV"), /^street-clean\.wav$/);
  expect(wav(streetCleanBytes)).toBeCloseTo(streetExpectedSamples / CLEAN_RATE, 2);

  await button("Original").click();
  await expect(button("Original")).toHaveAttribute("aria-pressed", "true");
  await settled();
  expect(Math.abs((await audio.evaluate(a => a.currentTime)) - seekMoment)).toBeLessThan(0.05);
  const streetOriginalBytes = await download(page, button("Save original WAV"), /^street-original\.wav$/);
  expect(wav(streetOriginalBytes)).toBeCloseTo(streetExpectedSamples / CLEAN_RATE, 2);

  const streetPair = assertCleanWavPair(streetCleanBytes, streetOriginalBytes, {
    expectedSampleCount: streetExpectedSamples,
    expectedDurationSec: 6.135,
    durationToleranceSec: 0.08,
    minRms: 0.015,
    minPeak: 0.15,
    minActiveFrameRatio: 0.25,
    maxClipRatio: 0.005,
    maxClipRun: 16,
    minCorr: 0.7,
    minLagMargin: 0.15,
    requireNoiseFloorDrop: true,
    maxNoiseFloorRatio: 0.85,
  });

  // 2. Start over and retry with a second saved file (podcast.mp3): verify fresh length, signal, clipping and alignment.
  await button("Start over").click();
  await expect(button("Try a sample")).toBeVisible();
  await expect(studio.locator(".output")).toBeEmpty();
  await studio.locator('input[type="file"]').setInputFiles(FIXTURES.podcast);
  await expect(button("Cleaned")).toHaveAttribute("aria-pressed", "true", { timeout: 120_000 });
  await expect(studio.locator(".filename")).toHaveText("podcast.mp3");
  await settled();

  const podcastExpectedSamples = await page.evaluate(async rate => {
    const ctx = new OfflineAudioContext(1, 1, rate);
    return (await ctx.decodeAudioData(await (await fetch("/examples/podcast.mp3")).arrayBuffer())).length;
  }, CLEAN_RATE);
  const podcastDuration = await audio.evaluate(a => a.duration);
  expect(Math.abs(podcastDuration - podcastExpectedSamples / CLEAN_RATE)).toBeLessThan(0.05);
  expect(Math.abs(podcastDuration - streetDuration)).toBeGreaterThan(1.0);
  await expect(timecode).toHaveText("0:00 / 0:04");

  const podcastCleanBytes = await download(page, button("Save clean WAV"), /^podcast-clean\.wav$/);
  await button("Original").click();
  await settled();
  const podcastOriginalBytes = await download(page, button("Save original WAV"), /^podcast-original\.wav$/);

  const podcastPair = assertCleanWavPair(podcastCleanBytes, podcastOriginalBytes, {
    expectedSampleCount: podcastExpectedSamples,
    expectedDurationSec: 4.575,
    durationToleranceSec: 0.08,
    minRms: 0.015,
    minPeak: 0.15,
    minActiveFrameRatio: 0.25,
    maxClipRatio: 0.005,
    maxClipRun: 16,
    minCorr: 0.75,
    minLagMargin: 0.15,
  });
  expect(podcastPair.clean.sha256).not.toBe(streetPair.clean.sha256);

  // 3. Prove known words survive in BOTH real exported clean WAVs via Speech to Text.
  await button("Cleaned").click();
  await settled();
  await studio.getByText("More options", { exact: true }).click();
  await button("Transcribe").click();
  await expect(page).toHaveURL(/\/transcribe$/);

  const txOutput = page.locator("#tx-output");
  await expect(txOutput).toContainText(/podcast/i, { timeout: 180_000 });
  await expect(page.locator("#tx-meta")).toContainText("podcast-clean.wav");
  const handedOff = await page.locator("#tx-original").evaluate(async audio =>
    new Uint8Array(await (await fetch(audio.src)).arrayBuffer()).toBase64());
  expect(sha256Hex(Buffer.from(handedOff, "base64"))).toBe(podcastPair.clean.sha256);
  const podcastCleanTxt = (await download(page, page.locator("#tx-txtBtn"), /^podcast-clean-transcript\.txt$/)).toString("utf8");
  assertTranscriptExport({
    displayed: await txOutput.innerText(),
    exported: podcastCleanTxt,
    expectedPhrases: ["started", "podcast", "closet", "studio"],
    forbiddenPhrases: ["red kite", "ocean"],
    minWords: 8,
  });

  // Upload the first exported clean WAV (street-clean.wav) and verify its known words survive cleaning too.
  await page.locator("#tx-file").setInputFiles({
    name: "street-clean.wav",
    mimeType: "audio/wav",
    buffer: streetCleanBytes,
  });
  await expect(page.locator("#tx-meta")).toContainText("street-clean.wav", { timeout: 180_000 });
  await expect(txOutput).toContainText(/red kite/i, { timeout: 180_000 });
  const streetCleanTxt = (await download(page, page.locator("#tx-txtBtn"), /^street-clean-transcript\.txt$/)).toString("utf8");
  assertTranscriptExport({
    displayed: await txOutput.innerText(),
    exported: streetCleanTxt,
    expectedPhrases: ["red kite", "sky", "ocean"],
    forbiddenPhrases: ["podcast", "closet", "studio"],
    minWords: 8,
  });

  await test.info().attach("clean-audio-export-proof.json", {
    contentType: "application/json",
    body: JSON.stringify({
      street: {
        expectedSamples: streetExpectedSamples,
        clean: { durationSec: streetPair.clean.durationSec, rms: streetPair.clean.rms, peak: streetPair.clean.peak, clipRatio: streetPair.clean.clipRatio, maxClipRun: streetPair.clean.maxClipRun, noiseFloorRms: streetPair.clean.noiseFloorRms, sha256: streetPair.clean.sha256 },
        original: { durationSec: streetPair.original.durationSec, rms: streetPair.original.rms, peak: streetPair.original.peak, noiseFloorRms: streetPair.original.noiseFloorRms, sha256: streetPair.original.sha256 },
        corr0: streetPair.corr0,
        corrPlus: streetPair.corrPlus,
        corrMinus: streetPair.corrMinus,
      },
      podcast: {
        expectedSamples: podcastExpectedSamples,
        clean: { durationSec: podcastPair.clean.durationSec, rms: podcastPair.clean.rms, peak: podcastPair.clean.peak, clipRatio: podcastPair.clean.clipRatio, maxClipRun: podcastPair.clean.maxClipRun, sha256: podcastPair.clean.sha256 },
        original: { durationSec: podcastPair.original.durationSec, rms: podcastPair.original.rms, peak: podcastPair.original.peak, sha256: podcastPair.original.sha256 },
        corr0: podcastPair.corr0,
        corrPlus: podcastPair.corrPlus,
        corrMinus: podcastPair.corrMinus,
      },
    }, null, 2),
  });
});

test("@transcribe @clean-audio export verifier rejects silent, clipped, wrong-length, shifted, passthrough and wrong-word outputs", async () => {
  const realWav = await readFile(FIXTURES.jfk);
  const valid = assertWavExport(realWav, { expectedRate: 16_000, expectedDurationSec: 11.0, expectedSampleCount: 176_000 });
  expect(valid.rms).toBeGreaterThan(0.05);

  let dataAt = 12;
  while (realWav.toString("ascii", dataAt, dataAt + 4) !== "data") dataAt += 8 + realWav.readUInt32LE(dataAt + 4);
  const dataStart = dataAt + 8;

  // 1. Silent output: zeroed PCM payload on the real fixture header.
  const silent = Buffer.from(realWav);
  silent.fill(0, dataStart);
  expect(() => assertWavExport(silent, { expectedRate: 16_000, expectedDurationSec: 11.0 })).toThrow(/silent/i);

  // 2. Clipped output: samples pushed to full-scale rail on a copy of the real fixture.
  const clipped = Buffer.from(realWav);
  for (let i = dataStart; i + 1 < clipped.length; i += 2) {
    const s = clipped.readInt16LE(i);
    clipped.writeInt16LE(s >= 0 ? 32767 : -32768, i);
  }
  expect(() => assertWavExport(clipped, { expectedRate: 16_000, expectedDurationSec: 11.0 })).toThrow(/clipped/i);

  // 3. Wrong decoded length: truncated copy with valid RIFF/data headers.
  const cutBytes = 16_000 * 2 * 4;
  const truncated = Buffer.from(realWav.subarray(0, dataStart + cutBytes));
  truncated.writeUInt32LE(truncated.length - 8, 4);
  truncated.writeUInt32LE(cutBytes, dataAt + 4);
  expect(() => assertWavExport(truncated, { expectedRate: 16_000, expectedDurationSec: 11.0 })).toThrow(/duration/i);

  // 4. Unchanged passthrough clean output: identical bytes rejected.
  const fixtureOptions = { expectedRate: valid.sampleRate };
  expect(() => assertCleanWavPair(realWav, realWav, fixtureOptions)).toThrow(/passthrough/i);

  // 5. Shift the saved recording by one 10 ms frame at its native rate.
  const shifted = Buffer.from(realWav);
  const shiftBytes = valid.sampleRate / 100 * 2;
  shifted.fill(0, dataStart, dataStart + shiftBytes);
  realWav.copy(shifted, dataStart + shiftBytes, dataStart, realWav.length - shiftBytes);
  expect(() => assertCleanWavPair(shifted, realWav, fixtureOptions)).toThrow(/alignment/i);

  // 6. Silent, wrong-word, stale-word and mismatched transcript exports.
  expect(() => assertTranscriptExport({
    displayed: "No speech detected. Try another file or recording.",
    exported: "No speech detected. Try another file or recording.\n",
    expectedPhrases: ["podcast"],
    minWords: 3,
  })).toThrow(/no-speech|silent/i);

  expect(() => assertTranscriptExport({
    displayed: "And so my fellow Americans ask not what your country can do for you.",
    exported: "And so my fellow Americans ask not what your country can do for you.\n",
    expectedPhrases: ["started", "podcast", "closet", "studio"],
    minWords: 8,
  })).toThrow(/missing expected phrase/i);

  expect(() => assertTranscriptExport({
    displayed: "We started this podcast in a closet. Now we have a studio and your country.",
    exported: "We started this podcast in a closet. Now we have a studio and your country.\n",
    expectedPhrases: ["started", "podcast", "closet", "studio"],
    forbiddenPhrases: ["country"],
    minWords: 8,
  })).toThrow(/forbidden|stale/i);

  expect(() => assertTranscriptExport({
    displayed: "We started this podcast in a closet. Now we have a studio.",
    exported: "Different text in the downloaded file.\n",
    expectedPhrases: ["started", "podcast", "closet", "studio"],
    minWords: 8,
  })).toThrow(/mismatch/i);
});
