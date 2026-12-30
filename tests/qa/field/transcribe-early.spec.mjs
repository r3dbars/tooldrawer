import { readFile } from "node:fs/promises";
import { test, expect } from "../fixture.mjs";
import { wavFile } from "../helpers/audio.mjs";

// A computer hears what it can before the whole recording is there: a long
// file's opening while the rest decodes, and a long take before Stop. The
// transcript must be the one a plain run gives.
test.use({ hasTouch: false, viewport: { width: 1280, height: 900 } });

const RATE = 16000;
// Five copies of the public JFK sample a second apart (59 seconds), or three, four
// minutes of silence and one more: 287 seconds and over 9 MB.
async function speechWav(long) {
  const bytes = await readFile(new URL("../../../public/examples/jfk.wav", import.meta.url));
  const at = bytes.indexOf("data") + 8;
  const speech = bytes.subarray(at, at + bytes.readUInt32LE(at - 4)), gap = Buffer.alloc(RATE * 2);
  return wavFile([speech, gap, speech, gap, speech, long ? Buffer.alloc(RATE * 2 * 240) : gap, speech, ...long ? [] : [gap, speech]], RATE);
}

// Note each stretch of audio sent to a model worker, and what was going on then.
async function watch(page) {
  await page.addInitScript(() => {
    window.sent = [];
    window.phase = "";
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message, ...rest) {
      if (message?.input instanceof Float32Array) window.sent.push([window.phase, message.input.length]);
      return post.call(this, message, ...rest);
    };
  });
}

// Hold the decode of the whole file, or change its samples, until the test says so.
async function holdDecode(page) {
  await page.addInitScript(() => {
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = async function (bytes) {
      const whole = window.wholeBytes && bytes.byteLength === window.wholeBytes;
      const audio = await decode.call(this, bytes);
      if (!whole) return audio;
      await new Promise(resolve => { window.release = resolve; });
      if (window.shift) audio.getChannelData(0)[16000] += 1e-4;
      return audio;
    };
  });
}

async function transcript(page, file) {
  await page.locator("#tx-file").setInputFiles(file);
  await expect(page.locator("#tx-output")).toBeVisible({ timeout: 120_000 });
  return page.locator("#tx-output").innerText();
}

for (const changed of [false, true]) {
  test(`@transcribe a long file's opening is heard while the rest decodes${changed ? ", and again if the whole file differs" : ""}`, async ({ page }) => {
    await watch(page);
    await holdDecode(page);
    await page.goto("/transcribe");
    const file = { name: "meeting.wav", mimeType: "audio/wav", buffer: await speechWav(true) };
    const plain = await transcript(page, file);
    expect(plain).toMatch(/^\[00:00\] .*ask not what your country can do for you/i);

    await page.evaluate(({ bytes, changed }) => {
      window.wholeBytes = bytes;
      window.shift = changed;
      window.sent = [];
      window.phase = "decoding";
    }, { bytes: file.buffer.length, changed });
    await page.locator("#tx-file").setInputFiles(file);
    // Words on screen, with the whole file still held in the decoder.
    await expect(page.locator("#tx-draft")).toContainText(/ask not what your country can do for you/i, { timeout: 60_000 });
    await expect(page.locator("#tx-progDeck")).toContainText("Decoding audio");
    await expect(page.locator("#tx-output")).toBeHidden();
    const early = await page.evaluate(() => window.sent.length);
    expect(early).toBeGreaterThan(1);
    await page.evaluate(() => { window.phase = "decoded"; window.release(); });
    await expect(page.locator("#tx-output")).toBeVisible({ timeout: 120_000 });
    expect(await page.locator("#tx-output").innerText()).toBe(plain);
    // Each chunk runs once, unless the decoder gave the opening other samples.
    const openings = await page.evaluate(() => window.sent.filter(([, n]) => n === window.sent[1][1]).length);
    expect(openings).toBe(changed ? 2 : 1);
  });
}

test("@transcribe cancelling while the opening is heard leaves the next file clean", async ({ page }) => {
  await holdDecode(page);
  await page.goto("/transcribe");
  const buffer = await speechWav(true);
  await page.evaluate(bytes => { window.wholeBytes = bytes; }, buffer.length);
  await page.locator("#tx-file").setInputFiles({ name: "meeting.wav", mimeType: "audio/wav", buffer });
  await expect(page.locator("#tx-draft")).toContainText(/fellow Americans/i, { timeout: 120_000 });
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-draft")).toBeHidden();
  await expect(page.locator("#tx-err")).toBeHidden();
  await page.locator("#tx-sampleBtn").click();
  await expect(page.locator("#tx-output")).toContainText(/your country/i, { timeout: 120_000 });
  const text = await page.locator("#tx-output").innerText();
  await page.evaluate(() => window.release());
  await page.waitForTimeout(500);
  await expect(page.locator("#tx-output")).toHaveText(text);
});

test("@transcribe @mic a long take is mostly heard before Stop, with the same transcript", async ({ page }) => {
  await watch(page);
  await page.clock.install();
  // A recorder that hands over the first 50 seconds when asked and the rest at Stop.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
    window.MediaRecorder = class extends EventTarget {
      mimeType = "audio/webm;codecs=opus";
      state = "inactive";
      given = 0;
      start() { this.state = "recording"; }
      give(end) {
        const event = Object.assign(new Event("dataavailable"), { data: window.take.slice(this.given, end) });
        this.given = end;
        this.ondataavailable(event);
        this.dispatchEvent(event);
      }
      requestData() { queueMicrotask(() => this.give(44 + 50 * 32000)); }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.give(window.take.size);
          this.onstop();
        });
      }
    };
  });
  await page.goto("/transcribe");
  const buffer = await speechWav(false);
  const plain = await transcript(page, { name: "take.wav", mimeType: "audio/wav", buffer });
  expect(plain.split(/\n+/).length).toBe(3);
  await page.evaluate(encoded => {
    window.take = new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))]);
    window.sent = [];
    window.phase = "recording";
  }, buffer.toString("base64"));
  const record = page.locator("#tx-recBtn");
  await page.locator("#tx-again").click(); // The first transcript took the place of Record.
  await record.click();
  await expect(record).toHaveAccessibleName("Stop recording");
  await page.clock.fastForward(20_000);
  expect(await page.evaluate(() => window.sent.length)).toBe(0);
  await page.clock.runFor(12_000);
  await expect.poll(() => page.evaluate(() => window.sent.length), { timeout: 30_000 }).toBeGreaterThan(0);
  // Nothing appears while the person speaks.
  await expect(page.locator("#tx-draft")).toBeHidden();
  await page.evaluate(() => { window.phase = "stopped"; });
  await record.click();
  await expect(page.locator("#tx-output")).toBeVisible({ timeout: 60_000 });
  expect(await page.locator("#tx-output").innerText()).toBe(plain);
  const sent = await page.evaluate(() => window.sent);
  expect(sent[0][0]).toBe("recording");
  // The opening chunk ran once, before Stop, and needed no preview after it.
  expect(sent.filter(([, n]) => n === sent[0][1])).toHaveLength(1);
});
