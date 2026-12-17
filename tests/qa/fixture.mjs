import { intercepted } from "./capture-metrics.mjs";
import { test as base, expect } from "@playwright/test";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

export { expect };

// Serve the same local artwork and optional examples in each simulated host.
// A late image request must not depend on a test API context during teardown.
export function localMedia(route, { examples = false } = {}) {
  const { origin, pathname } = new URL(route.request().url());
  if (origin !== "https://tooldrawer.app") return;
  const art = /^\/art\/(?:(?:grid\/)?[a-z0-9-]+\.webp|flat\/[a-z0-9-]+\.svg)$/.test(pathname);
  if (!art && !(examples && /^\/examples\/(?:speech\/v1\/|voices\/(?:names\/)?)?[a-z0-9_-]+\.[a-z0-9]+$/.test(pathname))) return;
  return route.fulfill({
    path: "public" + pathname,
    headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
  });
}

export const test = base.extend({
  // Sending an entire 92 MB file via the browser debugger can close Chrome.
  // Stream verified QA weights through a loopback-only redirect instead.
  modelOrigin: [async ({}, use) => {
    if (process.env.QA_MODEL_CACHE !== "1") return use(null);
    const server = createServer((req, res) => {
      const compressed = process.env.QA_VOICE_GZIP === "1" && req.url.endsWith(".bin.gz");
      const path = (compressed ? "dist/voice-model" : "dist/qa-models") + req.url;
      if (!/^\/[0-9a-f]{64}\.bin(?:\.gz)?$/.test(req.url) || !existsSync(path)) return res.writeHead(404).end();
      res.writeHead(200, {
        "content-length": statSync(path).size,
        ...(compressed ? {"content-encoding":"gzip"} : {}),
        "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin",
      });
      const stream = createReadStream(path);
      res.on("close", () => stream.destroy());
      stream.on("error", () => res.destroy()).pipe(res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try { await use("http://127.0.0.1:" + server.address().port); }
    finally { server.close(); }
  }, { scope: "worker" }],
  page: async ({ page, modelOrigin }, use, info) => {
    if (modelOrigin) {
      await page.context().route(/^https:\/\/models\.tooldrawer\.app\/v1\/[0-9a-f]{64}\.bin(?:\.gz)?$/, route => {
        const path = new URL(route.request().url()).pathname.slice(3);
        const compressed = process.env.QA_VOICE_GZIP === "1" && path.endsWith(".bin.gz");
        if (route.request().method() !== "GET" || !existsSync((compressed ? "dist/voice-model" : "dist/qa-models") + path)) return route.fallback();
        return route.fulfill({ status: 302, headers: {
          "access-control-allow-origin": "*", location: modelOrigin + path,
        } });
      });
    }
    const errors = [], writes = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method()))
        writes.push(request);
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
    for (const request of writes) {
      if (!intercepted.has(request)) errors.push(request.method() + " " + new URL(request.url()).origin);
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
