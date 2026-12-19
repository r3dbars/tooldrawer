// Image Upscaler with the compact 4x model: the website and the local CLI give
// the same pixels, the GPU and CPU paths agree, large images on the CPU take
// the quick model, and a model that cannot load falls back to the small one.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test, expect, download } from "./fixture.mjs";

// The compact model's files, on the mirror and at their source.
const COMPACT = /realesr-general-x4v3|7b10e80021ec3e0ff35017ae5022791879d93a799b2e201e1010a37510202266|19e86172c2f4345a40ac5b3467bcaa6702623d24f3defdf9feceb7a070f28288/;

// A small synthetic screenshot: lettering, a gradient, hard color edges and a
// fully transparent corner. Hard alpha only, so canvas and sharp read the same colors.
// The CLI's own image library, from its package.
const sharp = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url))("sharp");

// A phone or a computer without WebGPU: the page sees no navigator.gpu.
const cpuOnly = page => page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined }));

async function sample(width = 180, height = 120) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#f4d35e"/><stop offset="1" stop-color="#0d3b66"/></linearGradient></defs>
    <rect width="${width}" height="${height}" fill="url(#g)"/>
    <rect x="12" y="14" width="${width - 24}" height="46" fill="#ffffff"/>
    <text x="18" y="44" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#1b1b1b">Order 4471-B</text>
    <circle cx="${width - 30}" cy="${height - 28}" r="18" fill="#ee6c4d"/>
  </svg>`;
  const opaque = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  for (let y = height - 30; y < height; y++)
    for (let x = 0; x < 40; x++) opaque.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);
  return { sharp, png: await sharp(opaque, { raw: { width, height, channels: 4 } }).png().toBuffer() };
}

async function enlarge(page, png, name = "order.png") {
  const panel = page.getByRole("main");
  await panel.locator('input[type="file"]').setInputFiles({ name, mimeType: "image/png", buffer: png });
  const save = panel.getByText("Save PNG", { exact: true });
  await expect(save).toBeVisible({ timeout: 170000 });
  return { panel, bytes: await download(page, save, /\.png$/) };
}

// RGB differences where both are opaque, and alpha differences everywhere.
async function compare(sharp, a, b) {
  const [x, y] = await Promise.all([a, b].map(bytes => sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })));
  expect([x.info.width, x.info.height]).toEqual([y.info.width, y.info.height]);
  let rgbMax = 0, rgbSum = 0, rgbCount = 0, alphaMax = 0, alphaSum = 0, over2 = 0;
  for (let k = 0; k < x.data.length; k += 4) {
    const da = Math.abs(x.data[k + 3] - y.data[k + 3]);
    alphaMax = Math.max(alphaMax, da);
    alphaSum += da;
    if (x.data[k + 3] < 255 || y.data[k + 3] < 255) continue;
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(x.data[k + c] - y.data[k + c]);
      rgbMax = Math.max(rgbMax, d);
      rgbSum += d;
      if (d > 2) over2++;
      rgbCount++;
    }
  }
  return { rgbMax, rgbMean: rgbSum / rgbCount, over2: over2 / rgbCount, alphaMax, alphaMean: alphaSum / (x.data.length / 4) };
}

test("@upscale @mobile website and CLI give the same enlarged pixels", async ({ page }) => {
  const { sharp, png } = await sample();
  await cpuOnly(page);
  await page.goto("/upscale");
  const { panel, bytes } = await enlarge(page, png);
  await expect(panel.getByRole("slider", { name: "Detail" })).toHaveValue("100");
  await expect(panel.locator(".enlargement")).toHaveAttribute("data-model", "enhance");
  await expect(panel.locator(".enlargement")).toHaveAttribute("data-backend", "wasm");
  const dir = await mkdtemp(path.join(os.tmpdir(), "td-upscale-"));
  try {
    const input = path.join(dir, "order.png");
    await writeFile(input, png);
    const { upscale } = await import("../../packages/tooldrawer/src/tools/upscale.mjs");
    const cli = await upscale({ inputPath: input, outputPath: path.join(dir, "cli.png") });
    expect(cli.model).toBe("realesr-general-x4v3");
    const { readFile } = await import("node:fs/promises");
    const diff = await compare(sharp, bytes, await readFile(cli.path));
    await test.info().attach("web-cli-diff.json", { contentType: "application/json", body: JSON.stringify(diff) });
    // Same model and arithmetic: only float rounding may differ.
    expect(diff.rgbMax).toBeLessThanOrEqual(2);
    expect(diff.rgbMean).toBeLessThan(0.05);
    // Alpha comes from each side's plain enlargement (canvas or sharp).
    expect(diff.alphaMean).toBeLessThan(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("@upscale @mobile a large photo on the CPU takes the quick model and says so", async ({ page }) => {
  const models = [];
  page.on("request", r => models.push(r.url()));
  // 400 x 320 is over the 50,000-pixel CPU budget but well inside the 0.6 MP limit.
  const { png } = await sample(400, 320);
  await cpuOnly(page);
  await page.goto("/upscale");
  const { panel, bytes } = await enlarge(page, png, "wide.png");
  expect(bytes.readUInt32BE(16)).toBe(1200);
  await expect(panel.locator(".note", { hasText: "For a sharper result on this device, crop to about 223 × 223 px." })).toBeVisible();
  await expect(panel.locator(".enlargement")).toHaveAttribute("data-model", "quick");
  await expect(panel.getByRole("slider", { name: "Detail" })).toHaveValue("50");
  expect(models.filter(u => COMPACT.test(u))).toEqual([]);
  expect(models.some(u => u.includes("super-resolution-10"))).toBe(true);
});

test("@upscale @mobile @error a compact model that cannot load falls back to the small model", async ({ page, context }) => {
  await context.route(COMPACT, route => route.abort());
  const { png } = await sample(90, 60);
  await cpuOnly(page);
  await page.goto("/upscale");
  const { panel, bytes } = await enlarge(page, png, "small.png");
  expect(bytes.readUInt32BE(16)).toBe(270);
  await expect(panel.locator(".note", { hasText: "The sharper model could not start here" })).toBeVisible();
  await expect(panel.getByRole("slider", { name: "Detail" })).toHaveValue("50");
});

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 }, hasTouch: false });

  test("@upscale @webgpu the GPU path matches the CPU across tile seams", async ({ page }) => {
    await page.goto("/upscale");
    const gpu = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()));
    test.skip(!gpu, "This browser has no WebGPU adapter");
    // 600 x 400 splits into two tiles across, so tile seams are compared too.
    const { sharp, png } = await sample(600, 400);
    const { panel, bytes: onGpu } = await enlarge(page, png, "wide.png");
    await expect(panel.locator(".enlargement")).toHaveAttribute("data-backend", "webgpu");
    await expect(panel.locator(".enlargement")).toHaveAttribute("data-model", "enhance");
    const dir = await mkdtemp(path.join(os.tmpdir(), "td-upscale-"));
    try {
      const input = path.join(dir, "wide.png");
      await writeFile(input, png);
      const { upscale } = await import("../../packages/tooldrawer/src/tools/upscale.mjs");
      const cli = await upscale({ inputPath: input, outputPath: path.join(dir, "cli.png") });
      const { readFile } = await import("node:fs/promises");
      const diff = await compare(sharp, onGpu, await readFile(cli.path));
      await test.info().attach("gpu-cpu-diff.json", { contentType: "application/json", body: JSON.stringify(diff) });
      // fp16 on the GPU against fp32 on the CPU: measured mean 0.12 to 0.25 levels, at most
      // 10, and under 0.3% of values more than 2 apart, on six held-out images.
      expect(diff.rgbMax).toBeLessThanOrEqual(12);
      expect(diff.rgbMean).toBeLessThan(0.4);
      expect(diff.over2).toBeLessThan(0.005);
      expect(diff.alphaMean).toBeLessThan(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
