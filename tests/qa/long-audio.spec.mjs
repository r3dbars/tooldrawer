import { writeFile, open, readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";

// Long recordings must end with a clear message, not a frozen or crashed tab.
// Transcribe refuses a file too large to read, a microphone take stops itself
// at its limit and is still transcribed, and Clean Audio refuses audio past
// its length limit. The large inputs are stand-ins: the oversized file only
// reports its size and the hour of recording is skipped with a fake clock.

// Mono 16-bit silence with a quiet tone, at a low rate to keep the fixture small.
function longWav(seconds, rate = 8000) {
  const samples = new Int16Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i += 7) samples[i] = 400;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

for (const tool of ["transcribe", "clean-audio", "identify-speakers", "remove-music"]) {
  test(`@${tool} a video without an audio track asks for a video with sound`, async ({ page }) => {
    const buffer = await readFile(new URL("../fixtures/camera-clip.mov", import.meta.url));
    // Remove only the audio track. Keep the movie and every byte offset intact.
    const audioTrack = buffer.lastIndexOf("trak", buffer.indexOf("soun"));
    expect(audioTrack).toBeGreaterThan(0);
    buffer.write("free", audioTrack);
    await page.goto("/" + tool);
    const speech = tool === "transcribe";
    const panel = page.locator(`main[data-panel="${tool}"]`);
    const file = panel.locator(speech ? "#tx-file" : '.studio input[type="file"]');
    await file.setInputFiles({ name: "movie.mov", mimeType: "video/quicktime", buffer });
    await expect(panel.getByText(/no audio track.*video with sound/i)).toBeVisible();
    await expect(panel.locator(speech ? "#tx-result" : ".studio .output")).toBeHidden();
  });

  test(`@${tool} a half-copied WAV gives a warning instead of a partial result`, async ({ page }) => {
    await page.goto("/" + tool);
    const speech = tool === "transcribe";
    const panel = page.locator(`main[data-panel="${tool}"]`);
    const file = panel.locator(speech ? "#tx-file" : '.studio input[type="file"]');
    const wav = longWav(4);
    await file.setInputFiles({ name: "empty.wav", mimeType: "audio/wav", buffer: Buffer.alloc(0) });
    await expect(panel.getByText("This file is empty. Choose another copy.")).toBeVisible();
    await file.setInputFiles({ name: "no-samples.wav", mimeType: "audio/wav", buffer: longWav(0) });
    await expect(panel.getByText(/This WAV has no audio samples/)).toBeVisible();
    const damaged = Buffer.from(wav);
    damaged.writeUInt16LE(65535, 32);
    await file.setInputFiles({ name: "damaged.wav", mimeType: "audio/wav", buffer: damaged });
    await expect(panel.getByText(/damaged header.*Export a new WAV/)).toBeVisible();
    await file.setInputFiles({ name: "copy.wav", mimeType: "audio/wav", buffer: wav.subarray(0, wav.length / 2) });
    await expect(panel.getByText(/This WAV file is incomplete/)).toBeVisible();
    await expect(panel.locator(speech ? "#tx-result" : ".studio .output")).toBeHidden();
  });
}

test("@transcribe a file over the size limit is refused before it is read", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#tx-drop").evaluate(drop => {
    const file = new File([new Uint8Array(16)], "fictional-all-day-meeting.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: 501 * 2 ** 20 });
    file.arrayBuffer = () => { window.readLargeFile = true; return Promise.reject(Error("read")); };
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { files: [file], types: ["Files"] } });
    drop.dispatchEvent(event);
  });
  await expect(page.locator("#tx-err")).toHaveText("This file is over 500 MB. Choose a shorter recording or an audio-only copy.");
  expect(await page.evaluate(() => window.readLargeFile)).toBeUndefined();
  await expect(page.locator("#tx-progDeck")).toBeHidden();
  await expect(page.locator("#tx-pickBtn")).toBeEnabled();
});

test("@transcribe @mic a recording stops itself at the limit and transcribes the take", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
    window.MediaRecorder = class {
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        window.recorderStopped = true;
        queueMicrotask(async () => {
          const take = await (await fetch("/examples/jfk.wav")).blob();
          this.ondataavailable({ data: take });
          this.onstop();
        });
      }
    };
  });
  await page.goto("/transcribe");
  // Load the speech model first, so skipping an hour cannot stall its download.
  const output = page.locator("#tx-output");
  await page.locator("#tx-sampleBtn").click();
  await expect(output).toContainText(/your country/i, { timeout: 120_000 });
  await page.getByRole("button", { name: "Start over" }).click();
  const record = page.locator("#tx-recBtn");
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await page.clock.fastForward("59:59");
  expect(await page.evaluate(() => window.recorderStopped)).toBeUndefined();
  await page.clock.fastForward("00:02");
  await expect(page.locator("#tx-err")).toHaveText("Recording stopped at 60 minutes. Transcribing what you recorded.");
  await expect(record).toHaveAttribute("aria-label", "Start recording");
  await expect(page.locator(".app")).not.toHaveClass(/recording/);
  // The take is kept: its words arrive and the note stays beside them.
  await expect(page.locator("#tx-meta span")).toHaveText(["Recording", /^\d+ words$/], { timeout: 60_000 });
  await expect(output).toContainText(/my fellow americans\b.*your country/is, { timeout: 60_000 });
  await expect(page.locator("#tx-err")).toHaveText(/^Recording stopped at 60 minutes/);
});

test("@clean-audio a partial WAV cannot pass as a complete stream when the browser cannot tell its length", async ({ page }) => {
  await page.addInitScript(() => {
    const duration = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "duration").get;
    Object.defineProperty(HTMLMediaElement.prototype, "duration", {
      configurable: true,
      get() { return this.preload === "metadata" ? Infinity : duration.call(this); },
    });
  });
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const wav = longWav(4);
  await studio.locator('input[type="file"]').setInputFiles({ name: "copy.wav", mimeType: "audio/wav", buffer: wav.subarray(0, -2) });
  await expect(studio.getByText(/This WAV file is incomplete/)).toBeVisible();
  await expect(studio.getByRole("button", { name: "Save clean WAV" })).toHaveCount(0);
});

test("@clean-audio a recording past two hours is refused with a clear limit", async ({ page }, testInfo) => {
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  const path = testInfo.outputPath("fictional-long-walk.wav");
  await writeFile(path, longWav(7201, 4000));
  await studio.locator('input[type="file"]').setInputFiles(path);
  await expect(studio.getByText("This recording is over 2 hours. Choose a shorter one, or trim it first.")).toBeVisible({ timeout: 60_000 });
  await expect(studio.getByRole("button", { name: "Cleaned", exact: true })).toHaveCount(0);
});

test("@clean-audio long recordings compare and save at full length", async ({ page }, testInfo) => {
  test.setTimeout(process.env.QA_LONG_WAV ? 900000 : 180000);
  // QA_LONG_WAV accepts a synthetic 7,200-second file for the full boundary run.
  const seconds = process.env.QA_LONG_WAV ? 7200 : 601;
  const path = process.env.QA_LONG_WAV || testInfo.outputPath("fictional-talk.wav");
  if (!process.env.QA_LONG_WAV) await writeFile(path, longWav(seconds));
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  await studio.locator('input[type="file"]').setInputFiles(path);
  const original = studio.getByRole("button", { name: "Original", exact: true });
  await expect(original).toBeVisible({ timeout: process.env.QA_LONG_WAV ? 800000 : 120000 });
  const player = studio.locator(".playback audio").first();
  await expect.poll(() => player.evaluate(a => a.duration)).toBe(seconds);
  await player.evaluate(a => { a.currentTime = a.duration - 6; return a.play(); });
  await original.click();
  await expect.poll(() => player.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 6);
  await studio.getByRole("button", { name: "Cleaned", exact: true }).click();
  await expect.poll(() => player.evaluate(a => a.currentTime)).toBeGreaterThan(seconds - 6);
  const saved = page.waitForEvent("download");
  await studio.getByRole("button", { name: "Save clean WAV" }).click();
  const file = await open(await (await saved).path());
  try {
    const size = 44 + seconds * 48000 * 2;
    expect((await file.stat()).size).toBe(size);
    const header = Buffer.alloc(44);
    await file.read(header, 0, 44, 0);
    expect(header.toString("ascii", 0, 4)).toBe("RIFF");
    expect(header.readUInt32LE(40)).toBe(size - 44);
  } finally {
    await file.close();
  }
});
