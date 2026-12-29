// The Background Remover on a real GPU, and what happens when that GPU fails.
// Chrome on a computer with a hardware adapter runs these. Some failures are
// staged by answering for the GPU runtime. Others are real: the test destroys
// the device or restarts the browser's GPU process.
import { capture } from "./capture-metrics.mjs";
import { test, expect, download } from "./fixture.mjs";

const RUNTIME = /onnxruntime-web@[^/]+\/dist\/ort\.(webgpu|jspi)\.min\.mjs/;
const hasGpu = page => page.evaluate(async () => {
  const adapter = await navigator.gpu?.requestAdapter();
  return !!adapter && !(adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) && !/Linux|X11|CrOS/.test(navigator.userAgent);
});

// A bright ball on a plain backdrop, with a transparent strip down the left.
async function photo(page, type = "image/png") {
  const base64 = await page.evaluate(async type => {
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
    const bytes = new Uint8Array(await (await c.convertToBlob({ type })).arrayBuffer());
    // One argument per byte can overflow the stack.
    return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
  }, type);
  return { name: "ball.png", mimeType: type, buffer: Buffer.from(base64, "base64") };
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
const studioOf = page => page.locator("main:not([hidden]) .studio");
const choose = async (page, file) => studioOf(page).locator('input[type="file"]').setInputFiles(file ?? await photo(page));
async function cutOut(page) {
  await choose(page);
  return checked(page);
}
async function checked(page) {
  const studio = studioOf(page);
  // The last cutout stays on screen, inert, until the next one is ready.
  await expect(studio.locator(".output:not([inert])").getByRole("img", { name: "Transparent cutout" })).toBeVisible({ timeout: 150_000 });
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

const device = "webgpu: { device: { lost: new Promise(() => {}), pushErrorScope() {}, popErrorScope: async () => null } }";
const failures = {
  "cannot start": "export const env = { wasm: {} }; export const InferenceSession = { create: async () => { throw Error('Failed to create a WebGPU device'); } };",
  // Every pixel is subject: a plausible picture that is wrong.
  "returns wrong numbers": `export const env = { wasm: {}, ${device} };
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

test("@cutout a GPU lost in the middle of a photo moves that photo to the CPU", async ({ page, context }) => {
  const events = await reports(page);
  // The real runtime, on a device that goes away once the model has the photo.
  const lose = `const ask = GPUAdapter.prototype.requestDevice;
    GPUAdapter.prototype.requestDevice = async function (...a) { return self.device = await ask.apply(this, a); };
    const post = self.postMessage;
    self.postMessage = function (m, ...a) { if (m.singlePassUnits) self.photo = true; return post.call(this, m, ...a); };
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...a) { submit.apply(this, a); if (self.photo) self.device.destroy(); };\n`;
  await context.route(RUNTIME, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: lose + await response.text() });
  });
  await page.goto("/cutout");
  test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
  await cutOut(page);
  await expect.poll(() => events.find(e => e.event === "run_finished")).toEqual(expect.objectContaining({ action: "step_complete", backend: "wasm" }));
});

// A local model can finish before the studio even shows progress. Hold the
// first GPU import so the action really lands inside the load, then let the
// real runtime continue. The website starts loading before a file is chosen.
async function duringLoad(page, file, action) {
  const release = Promise.withResolvers();
  let requested = false;
  await page.context().route(RUNTIME, async route => {
    requested = true;
    await release.promise;
    await route.fallback();
  }, { times: 1 });
  try {
    await page.goto("/cutout");
    test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
    await choose(page, file);
    await expect.poll(() => requested).toBe(true);
    await expect(studioOf(page).getByRole("status").first()).toContainText(/Loading|Preparing/, { timeout: 150_000 });
    await action();
  } finally {
    release.resolve();
  }
}

for (const when of ["while the model loads", "once the picture is up", "before the PNG is made"]) {
  test(`@cutout a GPU restart ${when} never leaves a blank picture`, async ({ page, context }) => {
    const cdp = await context.newCDPSession(page), studio = studioOf(page);
    const restart = () => cdp.send("Browser.crashGpuProcess");
    // Hold every PNG until the restart is over, so none is made from a picture still in GPU memory.
    const holdPngs = () => page.evaluate(() => {
      const ready = new Promise(resolve => { window.makePngs = resolve; });
      const { toBlob } = HTMLCanvasElement.prototype, { convertToBlob } = OffscreenCanvas.prototype;
      HTMLCanvasElement.prototype.toBlob = function (...args) { ready.then(() => toBlob.apply(this, args)); };
      OffscreenCanvas.prototype.convertToBlob = function (...args) { return ready.then(() => convertToBlob.apply(this, args)); };
    });
    if (when === "while the model loads") await duringLoad(page, undefined, restart);
    else {
      await page.goto("/cutout");
      test.skip(!await hasGpu(page), "Needs a hardware WebGPU adapter");
      const file = await photo(page);
      if (when === "before the PNG is made") await holdPngs();
      await choose(page, file);
      await expect(studio.locator(".checker canvas")).toBeVisible({ timeout: 150_000 });
      const cleared = when === "before the PNG is made" && studio.locator(".checker canvas").first().evaluate(canvas =>
        new Promise(resolve => canvas.addEventListener("contextlost", resolve, { once: true })).then(() => {}));
      await restart();
      if (cleared) {
        await cleared;
        await page.evaluate(() => window.makePngs());
      }
    }
    await checked(page);
    // The colored copy is made from the picture on the page.
    await studio.getByRole("button", { name: "White", exact: true }).click();
    const white = await download(page, studio.getByRole("button", { name: "Save with white background" }), /-cutout-white\.png$/);
    expect(await page.evaluate(async base64 => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
      const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      g.drawImage(bitmap, 0, 0);
      return [[450, 300], [800, 60]].map(([x, y]) => [...g.getImageData(x, y, 1, 1).data].map(v => v > 200).join());
    }, white.toString("base64")), "the ball is orange and the wall is white").toEqual(["true,false,false,true", "true,true,true,true"]);
  });
}

test("@cutout another photo in the middle of a job, and Cancel, leave the next one right", async ({ page }) => {
  const studio = studioOf(page), blank = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = c.height = 300;
    c.getContext("2d").fillRect(0, 0, 300, 300);
    return c.toDataURL().split(",")[1];
  });
  const other = { name: "black.png", mimeType: "image/png", buffer: Buffer.from(blank, "base64") };
  const cancel = studio.getByRole("button", { name: "Cancel", exact: true });
  await duringLoad(page, other, () => cancel.click());
  await expect(cancel).toBeHidden();
  await cutOut(page);
  await studio.getByRole("button", { name: "Start over" }).click();
  // With the model ready, hold only the second black photo's decode. Its
  // late completion after Cancel must not overwrite the next picture.
  await page.evaluate(() => {
    const decode = window.createImageBitmap, release = Promise.withResolvers();
    window.resumeDecode = release.resolve;
    window.createImageBitmap = async (...args) => {
      if (args[0]?.name === "black.png") await release.promise;
      return decode(...args);
    };
  });
  await choose(page, other);
  await cancel.click();
  await expect(cancel).toBeHidden();
  await choose(page);
  await page.evaluate(() => window.resumeDecode());
  await checked(page);
});

test("@cutout a sideways photo comes out upright", async ({ page }) => {
  await page.goto("/cutout");
  const file = await photo(page, "image/jpeg");
  // An Exif block that says: turn this a quarter clockwise.
  const exif = Buffer.from("ffe1002245786966000049492a00080000000100120103000100000006000000000000 00".replace(/ /g, ""), "hex");
  file.buffer = Buffer.concat([file.buffer.subarray(0, 2), exif, file.buffer.subarray(2)]);
  await choose(page, { ...file, name: "ball.jpg" });
  const studio = studioOf(page);
  // The last cutout stays on screen, inert, until the next one is ready.
  await expect(studio.locator(".output:not([inert])").getByRole("img", { name: "Transparent cutout" })).toBeVisible({ timeout: 150_000 });
  const bytes = await download(page, studio.getByRole("button", { name: "Save transparent PNG", exact: true }), /-cutout\.png$/);
  // 900 × 600 with its ball at (450, 300) becomes 600 × 900 with it at (300, 450).
  expect(await page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    return [bitmap.width, bitmap.height, ...[[300, 450], [300, 60], [540, 800]].map(([x, y]) => g.getImageData(x, y, 1, 1).data[3])];
  }, bytes.toString("base64"))).toEqual([600, 900, 255, 0, 0]);
});

test("@cutout black wire glasses on transparency keep their rims and clear lenses", async ({ page }) => {
  await page.goto("/cutout");
  const source = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 256;
    const g = c.getContext("2d");
    g.lineWidth = 5;
    for (const x of [152, 360]) {
      g.beginPath();
      g.arc(x, 128, 84, 0, 2 * Math.PI);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(236, 128);
    g.quadraticCurveTo(256, 106, 276, 128);
    g.stroke();
    return c.toDataURL().split(",")[1];
  });
  await choose(page, { name: "wire.png", mimeType: "image/png", buffer: Buffer.from(source, "base64") });
  const studio = studioOf(page);
  const save = studio.getByRole("button", { name: "Save transparent PNG", exact: true });
  await expect(save).toBeVisible({ timeout: 150_000 });
  await expect(studio.getByText("No clear subject found.")).toHaveCount(0);
  const bytes = await download(page, save, /-cutout\.png$/);
  expect(await page.evaluate(async images => {
    const [original, saved] = await Promise.all(images.map(async src => {
      const img = await createImageBitmap(await (await fetch("data:image/png;base64," + src)).blob());
      const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
      g.drawImage(img, 0, 0);
      return g.getImageData(0, 0, img.width, img.height);
    }));
    return original.width === saved.width && original.height === saved.height &&
      original.data.every((value, i) => value === saved.data[i]);
  }, [source, bytes.toString("base64")])).toBe(true);
});

test("@cutout a photo with nothing in it says so", async ({ page }) => {
  await page.goto("/cutout");
  const plain = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640;
    c.height = 480;
    c.getContext("2d").fillRect(0, 0, 640, 480);
    return c.toDataURL().split(",")[1];
  });
  await choose(page, { name: "dark.png", mimeType: "image/png", buffer: Buffer.from(plain, "base64") });
  const note = studioOf(page).getByText("No clear subject found.");
  await expect(note).toBeVisible({ timeout: 150_000 });
  await cutOut(page);
  await expect(note).toHaveCount(0);
});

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
