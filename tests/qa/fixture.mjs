import { intercepted } from "./capture-metrics.mjs";
import { test as base, expect } from "@playwright/test";
import { serveModels, routeModels } from "../../scripts/bench/mcp-perf-serve.mjs";
import { readFile } from "node:fs/promises";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { ERROR_NAMES } from "../../src/telemetry/vocab.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";

export { expect };

// Serve the same local artwork and optional examples in each simulated host.
// A late image request must not depend on a test API context during teardown.
export function localMedia(route, { examples = false } = {}) {
  const { origin, pathname } = new URL(route.request().url());
  if (origin !== "https://tooldrawer.app") return;
  const art = /^\/art\/(?:(?:grid\/)?[a-z0-9-]+\.webp|(?:flat|tools)\/[a-z0-9-]+\.svg)$/.test(pathname);
  const depth = /^\/examples\/depth\/[a-z0-9_-]+\.webp$/.test(pathname);
  // Panel code that loads on demand comes from this build, never from the live site.
  const code = /^\/tool-local-[0-9a-f]{12}\.js$/.test(pathname);
  if (!art && !code && !(examples && depth) && !(examples && /^\/examples\/(?:depth\/|speech\/v\d\/|voices\/(?:names\/)?)?[a-z0-9_-]+\.[a-z0-9]+$/.test(pathname))) return;
  return route.fulfill({
    path: "public" + pathname,
    headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
  });
}

// Website basic diagnostics are on by default, so a flow that opens a site page
// (for example /transcribe to check an export) posts them to its own origin.
// Allow only that: a same-origin /api/events batch where every event is a basic
// event with basic: true, only basic fields, and only numbers, booleans, fixed
// lowercase labels and IDs, or a fixed error name as values. Anything else, or
// any text, is a failure.
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export function basicReport(request, info) {
  const url = new URL(request.url());
  if (request.method() !== "POST" || url.pathname !== "/api/events") return false;
  try { if (url.origin !== new URL(info.project.use.baseURL).origin) return false; } catch { return false; }
  let events;
  try { events = JSON.parse(request.postData() || ""); } catch { return false; }
  return Array.isArray(events) && events.length > 0 && events.length <= 8 && events.every(e =>
    e && typeof e === "object" && !Array.isArray(e) && e.basic === true && e.surface === "web" && basicEvent(e.event, e.action) &&
    Object.entries(e).every(([key, value]) => BASIC_FIELD_SET.has(key) &&
      (typeof value === "boolean" || Number.isFinite(value) ||
        (typeof value === "string" && (key === "err_name" ? ERROR_NAMES.includes(value) : LABEL.test(value))))));
}

export const test = base.extend({
  // Sending an entire 92 MB file via the browser debugger can close Chrome.
  // Stream verified QA weights through a loopback-only redirect instead.
  modelOrigin: [async ({}, use) => {
    if (process.env.QA_MODEL_CACHE !== "1") return use(null);
    const server = await serveModels();
    try { await use(server.origin); }
    finally { server.close(); }
  }, { scope: "worker" }],
  page: async ({ page, modelOrigin }, use, info) => {
    if (modelOrigin) await routeModels(page.context(), modelOrigin);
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
    // QA evidence only. Keep tickets, inputs and raw request bodies out of the report.
    if (process.env.TD_QA_MATRIX === "1") {
      const labels = new Set();
      for (const request of writes) {
        if (request.method() !== "POST" || !/^\/api\/(panel-)?events$/.test(new URL(request.url()).pathname)) continue;
        const batch = request.postDataJSON();
        for (const row of batch.events ?? batch) {
          if (row.event === "control" && CONTROL_SET.has(row.action) && ["panel", "web"].includes(row.surface))
            labels.add(row.surface + "/" + row.action);
        }
      }
      await info.attach("qa-control-labels", { body: JSON.stringify([...labels]), contentType: "application/json" });
    }
    if (!page.isClosed()) {
      const log = await page.evaluate(() => window.mediaLog).catch(() => []);
      if (log?.length) await info.attach("playback.json", { body: JSON.stringify(log, null, 2), contentType: "application/json" });
    }
    for (const request of writes) {
      if (!intercepted.has(request) && !basicReport(request, info)) errors.push(request.method() + " " + new URL(request.url()).origin);
    }
    expect(errors, "Uncaught errors or unexpected writes").toEqual([]);
  },
});

// Tests can hold the next image decode in any frame to cancel a busy run: set
// window.__decodeDelay (ms) in that frame before the files are chosen.
export async function holdable(page) {
  await page.addInitScript(() => {
    const original = self.createImageBitmap;
    if (!original) return;
    self.createImageBitmap = async function (...args) {
      const wait = self.__decodeDelay;
      self.__decodeDelay = 0;
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return original.apply(this, args);
    };
  });
}

export async function rpc(request, method, params = {}, headers) {
  const response = await request.post("/mcp", { headers, data: { jsonrpc: "2.0", id: 1, method, params } });
  expect(response.ok()).toBe(true);
  const body = await response.json();
  expect(body.error, params.name || method).toBeUndefined();
  return body.result;
}

// Simulate one sandbox refusal. The retry must still reach Chrome's downloader.
export async function blockNextDownload(page) {
  await page.evaluate(() => {
    const anchor = window.HTMLAnchorElement.prototype, click = anchor.click;
    anchor.click = function () {
      if (!this.download) return click.call(this);
      anchor.click = click;
      throw new DOMException("Blocked", "SecurityError");
    };
  });
}

export async function download(page, button, suffix) {
  // A double press gives one file. The key says Saved until it takes the next press.
  await expect(button).not.toHaveAttribute("data-saved");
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

// Navigate from the current control, including across a chat frame.
export async function tabTo(page, button) {
  await expect(button).toBeEnabled();
  for (let i = 0; i < 32; i++) {
    await page.keyboard.press("Tab");
    if (await button.evaluate(el => el === document.activeElement)) break;
  }
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport({ ratio: 0.99 });
  await expect(button).toHaveJSProperty("disabled", false);
  expect(await button.evaluate(el => {
    const r = el.getBoundingClientRect();
    return el.matches(":focus-visible") && el.contains(document.elementFromPoint(
      r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
}

// Check the keyboard indicator itself as well as DOM focus.
export async function expectFocusRing(control) {
  await expect(control).toBeFocused();
  await expect(control).toBeInViewport();
  expect(await control.evaluate(node => {
    // The file button draws its ring on the key inside it.
    // The transcript draws its ring on the card around it.
    const style = getComputedStyle(node.querySelector(":scope.pick strong") || node.closest(".tx-read:has(#tx-output:focus-visible)") || node);
    return node.matches(":focus-visible") && parseFloat(style.outlineWidth) > 0 &&
      style.outlineStyle !== "none" && style.outlineColor !== "rgba(0, 0, 0, 0)";
  }), "visible focus outline").toBe(true);
}
