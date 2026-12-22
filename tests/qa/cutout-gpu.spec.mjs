// The Background Remover on a real GPU, and what happens when that GPU fails.
// Chrome on a computer with a hardware adapter runs the first test there. The
// failures are staged by answering for the GPU runtime, so they run anywhere
// an adapter exists.
import { capture } from "./capture-metrics.mjs";
import { test, expect, download } from "./fixture.mjs";

const RUNTIME = /onnxruntime-web@[^/]+\/dist\/ort\.webgpu\.min\.mjs/;
const hasGpu = page => page.evaluate(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  return !!adapter && !(adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) && !/Linux|X11|CrOS/.test(navigator.userAgent);
});

// A bright ball on a plain backdrop, with a transparent strip down the left.
async function photo(page) {
  const base64 = await page.evaluate(async () => {
    const c = new OffscreenCanvas(900, 600), g = c.getContext("2d");
    g.fillStyle = "#d6dfe4";
    g.fillRect(60, 0, 840, 600);
    const ball = g.createRadialGradient(410, 260, 10, 450, 300, 190);
    ball.addColorStop(0, "#ffb36b");
    ball.addColorStop(1, "#d4511f");
    g.fillStyle = ball;
    g.beginPath();
    g.arc(450, 300, 180, 0, Math.PI * 2);
    g.fill();
    const bytes = new Uint8Array(await (await c.convertToBlob()).arrayBuffer());
    return btoa(String.fromCharCode(...bytes));
  });
  return { name: "ball.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}
const alphas = (page, bytes) => page.evaluate(async base64 => {
  const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
  const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
  g.drawImage(bitmap, 0, 0);
  const at = (x, y) => g.getImageData(x, y, 1, 1).data[3];
  // Alpha a person cannot see, which other apps still select and trim around.
  let unclean = 0;
  const { data } = g.getImageData(0, 0, bitmap.width, bitmap.height);
  for (let i = 3; i < data.length; i += 4) if ((data[i] > 0 && data[i] < 5) || (data[i] > 250 && data[i] < 255)) unclean++;
  return { unclean, size: [bitmap.width, bitmap.height], ball: at(450, 300), edge: at(300, 300), wall: at(800, 60), strip: at(20, 300) };
}, bytes.toString("base64"));

// Detailed reports, so the events name their backend. All are answered locally.
async function reports(page) {
  await page.addInitScript(() => localStorage.setItem("td-metrics-v1", "on"));
  return capture(page);
}
async function cutOut(page) {
  const studio = page.locator("main:not([hidden]) .studio");
  await studio.locator('input[type="file"]').setInputFiles(await photo(page));
  await expect(studio.locator(".checker canvas")).toBeVisible({ timeout: 150_000 });
  const save = studio.getByRole("button", { name: "Save transparent PNG", exact: true });
  const result = await alphas(page, await download(page, save, /-cutout\.png$/));
  expect(result).toEqual({ unclean: 0, size: [900, 600], ball: 255, edge: 255, wall: 0, strip: 0 });
  await expect(studio.getByRole("button", { name: "Retry", exact: true })).toBeHidden();
  return studio;
}

test("@cutout runs on the GPU and saves the picture it shows", async ({ page }) => {
  const events = await reports(page);
  await page.goto("/cutout");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  const studio = await cutOut(page);
  // The comparison uses the photo already on the page.
  const slider = studio.getByRole("slider", { name: "Reveal original photo" });
  await slider.focus();
  await slider.press("End");
  await expect(studio.locator(".checker canvas.before")).toBeVisible();
  const loads = () => events.filter(e => e.event === "model_load" && e.model_id === "segment");
  await expect.poll(() => loads().some(e => e.action === "ready")).toBe(true);
  expect(new Set(loads().map(e => e.backend))).toEqual(new Set(["webgpu"]));
  await expect.poll(() => events.find(e => e.event === "run_finished")?.backend).toBe("webgpu");
  // A second photo reuses the loaded model.
  const before = loads().length;
  await cutOut(page);
  expect(loads().slice(before).filter(e => e.action === "start")).toEqual([]);
});

const failures = {
  "cannot start": "export const env = { wasm: {} }; export const InferenceSession = { create: async () => { throw Error('Failed to create a WebGPU device'); } };",
  // Every pixel is subject: a plausible picture that is wrong.
  "returns wrong numbers": `export const env = { wasm: {} };
    export class Tensor { dispose() {} }
    export const InferenceSession = { create: async () => ({ run: async () => ({
      alphas: { getData: async () => new Float32Array(1024 * 1024).fill(1), dispose() {} } }) }) };`,
};
for (const [name, body] of Object.entries(failures)) {
  test(`@cutout moves to the CPU when the GPU ${name}`, async ({ page, context }) => {
    const events = await reports(page);
    let asked = 0;
    await context.route(RUNTIME, route => {
      asked++;
      return route.fulfill({ contentType: "text/javascript", body, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
    });
    await page.goto("/cutout");
    test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
    await cutOut(page);
    expect(asked).toBeGreaterThan(0);
    const fallback = () => events.find(e => e.event === "model_load" && e.action === "fallback");
    await expect.poll(fallback).toBeTruthy();
    expect(fallback()).toEqual(expect.objectContaining({ model_id: "segment", backend: "wasm", fallback: true, fallback_reason: "gpu_init_failed" }));
    await expect.poll(() => events.find(e => e.event === "run_finished")).toEqual(expect.objectContaining({ action: "step_complete", backend: "wasm" }));
    // The next photo goes straight to the CPU.
    const tries = asked;
    await cutOut(page);
    expect(asked).toBe(tries);
  });
}

test("@cutout @error blocked code hosts stay quiet on open, then the job says what to do", async ({ page, context }) => {
  const runtime = [], library = [];
  await context.route(/^https:\/\/(?:cdn|fastly)\.jsdelivr\.net\/npm\//, route => {
    (RUNTIME.test(route.request().url()) ? runtime : library).push(route.request().url());
    return route.abort("internetdisconnected");
  });
  await page.goto("/cutout");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  const retry = studio.getByRole("button", { name: "Retry", exact: true });
  // Opening the page tries the GPU, then the CPU, each from both hosts.
  await expect.poll(() => [runtime.length, library.length], { timeout: 90_000 }).toEqual([2, 2]);
  await expect(page.locator(".open-download")).toBeHidden();
  await expect(retry).toBeHidden();
  await expect(studio).not.toContainText("Could not load");

  await studio.locator('input[type="file"]').setInputFiles(await photo(page));
  await expect(studio.getByRole("status")).toHaveText("Could not load this tool. Check your connection, then choose Retry.");
  await expect(retry).toBeVisible();
  expect(library.length, "the job requests the library again").toBeGreaterThan(2);
  expect(runtime.length, "the job goes straight to the CPU").toBe(2);
});
