import { test as base, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

export { expect };
export const test = base.extend({
  page: async ({ page }, use, info) => {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        errors.push(request.method() + " " + new URL(request.url()).origin);
    });
    await page.addInitScript(() => {
      // Never touch the machine's clipboard. Keep the actual audio element and decoder.
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async text => { window.copied = text; },
        readText: async () => window.copied || "",
      }});
      window.mediaLog = [];
      window.Audio = class extends Audio {
        constructor(...args) {
          super(...args);
          window.player = this;
          for (const event of ["playing", "pause", "ended", "error", "seeked", "loadedmetadata"])
            this.addEventListener(event, () => window.mediaLog.push({
              event, source: this.src.split(":")[0], time: this.currentTime, duration: this.duration,
            }));
        }
      };
    });
    await use(page);
    if (!page.isClosed()) {
      const log = await page.evaluate(() => window.mediaLog).catch(() => []);
      if (log?.length) await info.attach("playback.json", { body: JSON.stringify(log, null, 2), contentType: "application/json" });
    }
    expect(errors, "Uncaught errors or unexpected writes").toEqual([]);
  },
});

export async function rpc(request, method, params = {}, headers) {
  const response = await request.post("/mcp", { headers, data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

export async function download(page, button, suffix) {
  const pending = page.waitForEvent("download", { timeout: 120_000 });
  await button.click();
  const file = await pending;
  expect(file.suggestedFilename().toLowerCase()).toMatch(suffix);
  const bytes = await readFile(await file.path());
  expect(bytes.length).toBeGreaterThan(0);
  await test.info().attach(file.suggestedFilename(), { body: bytes });
  return bytes;
}

export function wav(bytes) {
  expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
  expect(bytes.toString("ascii", 8, 12)).toBe("WAVE");
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
  let sum = 0;
  for (let i = 44; i < bytes.length; i += 2) sum += (bytes.readInt16LE(i) / 32768) ** 2;
  expect(Math.sqrt(sum / ((bytes.length - 44) / 2)), "silent WAV").toBeGreaterThan(0.001);
  return (bytes.length - 44) / bytes.readUInt32LE(28);
}

export async function fits(page) {
  for (const width of [360, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
  }
}
