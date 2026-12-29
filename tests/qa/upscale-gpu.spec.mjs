// The Image Upscaler on a real GPU, on the CPU with threads, and what happens
// when the GPU fails. Chrome on a computer with a hardware adapter runs these.
// Two failures are staged by answering for the GPU runtime. The other is real:
// the test destroys the device.
import { capture } from "./capture-metrics.mjs";
import { test, expect, download } from "./fixture.mjs";

const RUNTIME = /onnxruntime-web@[^/]+\/dist\/ort\.(webgpu|jspi)\.min\.mjs/;
const hasGpu = page => page.evaluate(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  return !!adapter && !(adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) && !/Linux|X11|CrOS/.test(navigator.userAgent);
});

// Lines, a round edge and soft shading, with a clear strip down the left. Large
// enough for six tiles on either path.
async function photo(page) {
  const base64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(600, 420), g = c.getContext("2d"), sky = g.createLinearGradient(0, 0, 600, 420);
    sky.addColorStop(0, "#2f6f8f");
    sky.addColorStop(1, "#e9c98a");
    g.fillStyle = sky;
    g.fillRect(40, 0, 560, 420);
    g.fillStyle = "#b8412a";
    g.beginPath();
    g.arc(320, 210, 120, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = "#fff7e6";
    for (let i = 0; i < 24; i++) {
      g.lineWidth = 1 + i % 3;
      g.beginPath();
      g.moveTo(40 + i * 26, 0);
      g.lineTo(i * 30, 420);
      g.stroke();
    }
    let s = "";
    for (const b of new Uint8Array(await (await c.convertToBlob()).arrayBuffer())) s += String.fromCharCode(b);
    return btoa(s);
  });
  return { name: "lines.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

// Detailed reports, so the events name their backend. All are answered locally.
async function reports(page) {
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  return capture(page);
}
async function enlarge(page) {
  const studio = page.locator("main:not([hidden]) .studio");
  await studio.locator('input[type="file"]').setInputFiles(await photo(page));
  const save = studio.getByRole("button", { name: "Save PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 150_000 });
  // On this phone 600 px goes into 332, less than a computer gives it, so the detail opens in view at 4×.
  expect(await studio.locator(".compare-frame").evaluate(e => e.offsetWidth)).toBe(332);
  await expect(studio.getByLabel("Zoom level")).toHaveText("4×");
  const png = await download(page, save, /\.png$/);
  await expect(studio.getByRole("button", { name: "Retry", exact: true })).toBeHidden();
  return png.toString("base64");
}
// Compare saved pictures level by level, where they are not clear.
const compare = (page, a, b) => page.evaluate(async files => {
  const [one, two] = await Promise.all(files.map(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    return { size: [bitmap.width, bitmap.height], data: g.getImageData(0, 0, bitmap.width, bitmap.height).data };
  }));
  let most = 0, sum = 0, count = 0, alpha = 0;
  for (let i = 0; i < one.data.length; i += 4) {
    alpha = Math.max(alpha, Math.abs(one.data[i + 3] - two.data[i + 3]));
    if (one.data[i + 3] < 255) continue;
    for (let c = 0; c < 3; c++, count++) {
      const off = Math.abs(one.data[i + c] - two.data[i + c]);
      sum += off;
      most = Math.max(most, off);
    }
  }
  return { size: one.size, same: one.size.join() === two.size.join(), most, mean: sum / count, alpha, clear: one.data[4 * (one.size[0] * 800 + 40) + 3] };
}, [a, b]);
const loadsIn = events => events.filter(e => e.event === "model_load" && e.model_id === "upscale");
const cpuOnly = page => page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));

test("@upscale a silent CPU runtime host still yields a saved 4× website image", async ({ page }) => {
  test.setTimeout(180_000);
  await cpuOnly(page);
  const events = await reports(page);
  const asked = [];
  await page.route(/^https:\/\/(cdn|fastly)\.jsdelivr\.net\/npm\/onnxruntime-web@[^/]+\/dist\/ort-wasm-simd-threaded\.wasm$/, route => {
    const host = new URL(route.request().url()).hostname;
    asked.push(host);
    if (host === "fastly.jsdelivr.net") return route.fallback();
    // Leave the primary request open until the worker switches hosts.
  });
  await page.goto("/upscale");
  const png = Buffer.from(await enlarge(page), "base64");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([2400, 1680]);
  expect(asked).toContain("cdn.jsdelivr.net");
  expect(asked).toContain("fastly.jsdelivr.net");
  await expect.poll(() => events.find(e => e.event === "run_finished")?.backend).toBe("wasm");
});

test("@upscale the GPU and the CPU save the same picture", async ({ page, context }) => {
  test.setTimeout(240_000);
  const events = await reports(page);
  await page.goto("/upscale");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  const gpu = await enlarge(page);
  await expect.poll(() => loadsIn(events).some(e => e.action === "ready")).toBe(true);
  expect(new Set(loadsIn(events).map(e => e.backend))).toEqual(new Set(["webgpu"]));
  await expect.poll(() => events.find(e => e.event === "run_finished")?.backend).toBe("webgpu");
  // A second photo reuses the loaded model.
  const before = loadsIn(events).length;
  expect(await enlarge(page)).toBe(gpu);
  expect(loadsIn(events).slice(before).filter(e => e.action === "start")).toEqual([]);

  // A computer without WebGPU finishes the same photo, with threads.
  const other = await context.newPage();
  await cpuOnly(other);
  const cpuEvents = await reports(other);
  await other.goto("/upscale");
  expect(await other.evaluate(() => crossOriginIsolated)).toBe(true);
  const cpu = await enlarge(other);
  await expect.poll(() => cpuEvents.find(e => e.event === "run_finished")?.backend).toBe("wasm");
  const result = await compare(page, gpu, cpu);
  expect(result).toEqual(expect.objectContaining({ size: [2400, 1680], same: true, alpha: 0, clear: 0 }));
  expect(result.most, "largest difference, in levels of 255").toBeLessThanOrEqual(2);
  expect(result.mean).toBeLessThan(0.01);
});

test("@upscale a GPU restart after the preview keeps both pictures and both export widths", async ({ page, context }) => {
  test.setTimeout(240_000);
  const events = await reports(page);
  await page.goto("/upscale");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  const studio = page.locator("main:not([hidden]) .studio");
  const save = studio.getByRole("button", { name: "Save PNG", exact: true });
  await studio.locator('input[type="file"]').setInputFiles(await photo(page));
  await expect(save).toBeEnabled({ timeout: 150_000 });
  await expect.poll(() => events.find(e => e.event === "run_finished")?.backend).toBe("webgpu");

  // Don't read the canvases or save a copy before the restart. A cleared
  // canvas still produces a valid PNG with precisely the right dimensions.
  const cdp = await context.newCDPSession(page);
  await cdp.send("Browser.crashGpuProcess");
  await expect.poll(() => page.evaluate(async () => !!(await navigator.gpu?.requestAdapter())), { timeout: 20_000 }).toBe(true);
  for (const [width, height] of [[2400, 1680], [300, 210]]) {
    if (width === 300) await studio.getByRole("spinbutton", { name: /Export width/ }).fill(String(width));
    const bytes = await download(page, save, /\.png$/);
    const saved = await page.evaluate(async base64 => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
      const { width, height } = bitmap;
      const g = new OffscreenCanvas(width, height).getContext("2d");
      g.drawImage(bitmap, 0, 0);
      bitmap.close();
      const [r, green, b, a] = g.getImageData(width * 0.525, height / 2, 1, 1).data;
      return { width, height, clear: g.getImageData(1, 1, 1, 1).data[3], red: r > 120 && green < 110 && b < 100 && a === 255 };
    }, bytes.toString("base64"));
    expect.soft(saved).toEqual({ width, height, clear: 0, red: true });
  }
  await expect.poll(() => studio.locator(".compare-side canvas").evaluateAll(nodes => nodes.map(c => {
    const g = c.getContext("2d");
    const [r, green, b, a] = g.getImageData(c.width * 0.525, c.height / 2, 1, 1).data;
    return g.getImageData(1, 1, 1, 1).data[3] === 0 && r > 120 && green < 110 && b < 100 && a === 255;
  }))).toEqual([true, true]);
});

const device = "webgpu: { device: { lost: new Promise(() => {}), pushErrorScope() {}, popErrorScope: async () => null } }";
const failures = {
  "cannot start": "export const env = { wasm: {} }; export const InferenceSession = { create: async () => { throw Error('Failed to create a WebGPU device'); } };",
  // A plausible picture that is wrong.
  "returns wrong numbers": `export const env = { wasm: {}, ${device} };
    export class Tensor { constructor(type, data, dims) { this.dims = dims; } dispose() {} }
    export const InferenceSession = { create: async () => ({ inputNames: ["input"], outputNames: ["output"], run: async ({ input: { dims: [, , h, w] } }) => ({
      output: { getData: async () => new Float32Array(48 * h * w).fill(0.5), dispose() {} } }) }) };`,
};
for (const [name, body] of Object.entries(failures)) {
  test(`@upscale moves to the CPU when the GPU ${name}`, async ({ page, context }) => {
    test.setTimeout(240_000);
    const events = await reports(page);
    let asked = 0;
    await context.route(RUNTIME, route => {
      asked++;
      return route.fulfill({ contentType: "text/javascript", body, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
    });
    await page.goto("/upscale");
    test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
    const first = await enlarge(page);
    expect(asked).toBeGreaterThan(0);
    const fallback = () => events.find(e => e.event === "model_load" && e.action === "fallback");
    await expect.poll(fallback).toBeTruthy();
    expect(fallback()).toEqual(expect.objectContaining({ model_id: "upscale", backend: "wasm", fallback: true, fallback_reason: "gpu_init_failed" }));
    await expect.poll(() => events.find(e => e.event === "run_finished")).toEqual(expect.objectContaining({ action: "step_complete", backend: "wasm" }));
    // The next photo goes straight to the CPU.
    const tries = asked;
    expect(await enlarge(page)).toBe(first);
    expect(asked).toBe(tries);
  });
}

test("@upscale a GPU lost in the middle of a photo moves that photo to the CPU", async ({ page, context }) => {
  test.setTimeout(240_000);
  const events = await reports(page);
  // The real runtime, on a device that goes away at the photo's third tile.
  const lose = `const ask = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...a) { return self.device = await ask.apply(this, a); };
    const post = self.postMessage;
    self.postMessage = function (m, ...a) { if (m.fraction > 0.2) self.lost = true; return post.call(this, m, ...a); };
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...a) { submit.apply(this, a); if (self.lost) self.device.destroy(); };\n`;
  await context.route(RUNTIME, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: lose + await response.text() });
  });
  await page.goto("/upscale");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  const rescued = await enlarge(page);
  await expect.poll(() => events.find(e => e.event === "run_finished")).toEqual(expect.objectContaining({ action: "step_complete", backend: "wasm" }));
  // No tile from the lost GPU is left in the picture.
  expect(await enlarge(page)).toBe(rescued);
});
