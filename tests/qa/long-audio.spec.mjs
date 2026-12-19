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
  await expect(page.locator("#tx-meta")).toContainText(/^Recording · \d+ words/, { timeout: 60_000 });
  await expect(output).toContainText(/my fellow americans\b.*your country/is, { timeout: 60_000 });
  await expect(page.locator("#tx-err")).toHaveText(/^Recording stopped at 60 minutes/);
});

test("@clean-audio a recording past ten minutes is refused with a clear limit", async ({ page }) => {
  await page.goto("/clean-audio");
  const studio = page.locator('main[data-panel="clean-audio"] .studio');
  await studio.locator('input[type="file"]').setInputFiles({ name: "fictional-long-walk.wav", mimeType: "audio/wav", buffer: longWav(601) });
  await expect(studio.getByText("Choose a recording up to 10 minutes long to clean.")).toBeVisible({ timeout: 60_000 });
  await expect(studio.getByRole("button", { name: "Cleaned", exact: true })).toHaveCount(0);
});
