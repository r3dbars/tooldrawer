import { test, expect, download } from "./fixture.mjs";

test.use({ viewport: { width: 320, height: 680 }, hasTouch: true });

test("@upscale @mobile local PNG has real enhancement, seamless tiles and alpha", async ({ page }) => {
  // Keep only weak references. Saving and zooming should use the finished
  // canvas, without retaining the model's RGB or the intermediate RGBA copy.
  await page.addInitScript(() => {
    const refs = window.enlargementBuffers = [];
    const context = CanvasRenderingContext2D.prototype, read = context.getImageData;
    context.getImageData = function (...args) {
      const image = read.apply(this, args);
      if (image.width === 948 && image.height === 876) refs.push(new WeakRef(image.data.buffer));
      return image;
    };
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", ({ data }) => {
          if (data?.result?.byteLength === 948 * 876 * 3) refs.push(new WeakRef(data.result.buffer));
        });
      }
    };
  });
  await page.goto("/upscale");
  const panel = page.getByRole("main");
  // Cross both tile boundaries. Keep a transparent margin, two contrasting
  // color blocks and a flat patch straddling the overlap.
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 237;
    c.height = 219;
    const g = c.getContext("2d");
    g.fillStyle = "#dc5925";
    g.fillRect(10, 10, 97, 209);
    g.fillStyle = "#386c86";
    g.fillRect(107, 10, 130, 209);
    return c.toDataURL().split(",")[1];
  });
  await panel.locator('input[type="file"]').setInputFiles({
    name: "blocks.png", mimeType: "image/png", buffer: Buffer.from(data, "base64"),
  });
  const save = panel.getByText("Save PNG", { exact: true });
  await expect(save).toBeVisible({ timeout: 115000 });
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("HeapProfiler.collectGarbage");
    const held = await page.evaluate(() => window.enlargementBuffers.map(ref => ref.deref()?.byteLength ?? 0));
    expect(held, "both scratch buffers are collectable while the preview is open").toEqual([0, 0]);
  } finally {
    await session.detach();
  }
  const viewport = panel.locator(".compare-frame");
  // A transparent input previews on a checkerboard so people can see the alpha survive.
  await expect(viewport).toHaveClass(/\balpha\b/);
  expect(await viewport.evaluate(e => getComputedStyle(e).backgroundImage)).toContain("conic-gradient");
  await panel.getByRole("button", { name: "Zoom in" }).tap();
  await expect(viewport).toHaveClass(/\bmagnified\b/);
  // The photo as plain resizing makes it, then with all the detail the model found.
  await expect(panel.getByRole("slider", { name: "Detail" })).toHaveCount(0);
  await expect(panel.getByRole("spinbutton", { name: /Export width/ })).toBeVisible();
  const preview = panel.locator(".compare-side canvas").nth(1);
  const edge = () => preview.evaluate(c => Array.from(c.getContext("2d").getImageData(416, 213, 24, 1).data));
  const plain = await panel.locator(".compare-side canvas").first().evaluate((c, [w, h]) => {
    const g = new OffscreenCanvas(w, h).getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(c, 0, 0, w, h);
    return Array.from(g.getImageData(416, 213, 24, 1).data);
  }, [948, 876]);
  const enhanced = await edge();
  expect(Math.max(...enhanced.map((v, i) => Math.abs(v - plain[i])))).toBeGreaterThan(1);
  const bytes = await download(page, save, /\.png$/);
  const result = await page.evaluate(async base64 => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const { width, height } = image;
    const g = new OffscreenCanvas(width, height).getContext("2d");
    g.drawImage(image, 0, 0);
    const pixel = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
    const patch = g.getImageData(816, 816, 34, 34).data;
    return { width, height, alpha: pixel(0, 0)[3], red: pixel(133, 133), blue: pixel(940, 870),
      edge: Array.from(g.getImageData(416, 213, 24, 1).data),
      spread: Math.max(...patch.filter((_, i) => i % 4 === 0)) - Math.min(...patch.filter((_, i) => i % 4 === 0)) };
  }, bytes.toString("base64"));
  expect(result).toMatchObject({ width: 948, height: 876, alpha: 0, edge: enhanced });
  expect(result.red[0]).toBeGreaterThan(190);
  expect(result.blue[2]).toBeGreaterThan(result.blue[0] + 50);
  expect(result.spread).toBeLessThan(10);
  await panel.getByRole("button", { name: "Fit image" }).click();
  expect(await panel.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});

test("@upscale @error an oversized image never starts the model or silently shrinks", async ({ page }) => {
  const models = [];
  page.on("request", r => { if (r.url().includes("realesr-general-x4v3")) models.push(r.url()); });
  await page.goto("/upscale");
  const panel = page.getByRole("main");
  const data = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 1025;
    return c.toDataURL().split(",")[1];
  });
  await panel.locator('input[type="file"]').setInputFiles({
    name: "banner.png", mimeType: "image/png", buffer: Buffer.from(data, "base64"),
  });
  await expect(panel.locator(".readout")).toContainText("banner.png is already large (1,025 × 150 px). Crop it to the part you want, then choose it again.");
  await expect(panel.getByText("Save PNG")).toHaveCount(0);
  expect(models).toEqual([]);
});

test("@upscale @mobile the sample takes the keyboard and shows more detail than resizing", async ({ page }) => {
  await page.goto("/upscale");
  const panel = page.getByRole("main");
  await panel.getByText("Try a sample").focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByText("Save PNG")).toBeVisible({ timeout: 115000 });
  // The pressed button is gone; focus moves to the result, not the page body.
  await expect(panel.locator(".compare-frame")).toBeFocused();
  // The opaque sample keeps the plain well.
  await expect(panel.locator(".compare-frame")).not.toHaveClass(/\balpha\b/);
  await expect(panel.getByRole("slider", { name: "Detail" })).toHaveCount(0);
  const width = panel.getByRole("spinbutton", { name: /Export width/ });
  await expect(width).toBeVisible();
  await width.focus();
  await expect(width).toBeFocused();
  // How much neighboring pixels differ, in the enlarged photo and in a plain resize.
  const preview = panel.locator(".compare-side canvas").nth(1);
  const size = await preview.evaluate(c => [c.width, c.height]);
  const enhanced = await preview.evaluate(c => {
    const { data, width } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
    let sum = 0;
    for (let i = 0; i < data.length - 4 * width; i += 4) sum += Math.abs(data[i + 1] - data[i + 5]) + Math.abs(data[i + 1] - data[i + 1 + 4 * width]);
    return sum / data.length;
  });
  const resized = await panel.locator(".compare-side canvas").first().evaluate((c, [w, h]) => {
    const g = new OffscreenCanvas(w, h).getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(c, 0, 0, w, h);
    const { data, width } = g.getImageData(0, 0, w, h);
    let sum = 0;
    for (let i = 0; i < data.length - 4 * width; i += 4) sum += Math.abs(data[i + 1] - data[i + 5]) + Math.abs(data[i + 1] - data[i + 1 + 4 * width]);
    return sum / data.length;
  }, size);
  expect(enhanced / resized).toBeGreaterThan(1.05);
  await test.info().attach("sample-texture.json", { contentType: "application/json",
    body: JSON.stringify({ enhanced, resized }) });
});
