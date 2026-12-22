import { test, expect, download } from "./fixture.mjs";

test.use({ viewport: { width: 320, height: 680 }, hasTouch: true });

test("@upscale @mobile local PNG has real enhancement, seamless tiles and alpha", async ({ page }) => {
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
  const viewport = panel.locator(".enlargement");
  // A transparent input previews on a checkerboard so people can see the alpha survive.
  await expect(viewport).toHaveClass(/\balpha\b/);
  expect(await viewport.evaluate(e => getComputedStyle(e).backgroundImage)).toContain("conic-gradient");
  await panel.getByText("View at 100%").tap();
  expect(await viewport.evaluate(e => e.scrollLeft)).toBeGreaterThan(0);
  const preview = panel.locator("canvas");
  const edge = () => preview.evaluate(c => Array.from(c.getContext("2d").getImageData(312, 160, 18, 1).data));
  const enhanced = await edge();
  await panel.getByText("Original", { exact: true }).tap();
  const original = await edge();
  expect(enhanced).not.toEqual(original);
  // Save PNG stays ready while the original shows, and still saves the
  // enhanced image.
  await expect(save).toBeEnabled();
  const bytes = await download(page, save, /-upscaled\.png$/);
  const result = await page.evaluate(async base64 => {
    const image = new Image();
    image.src = "data:image/png;base64," + base64;
    await image.decode();
    const { width, height } = image;
    const g = new OffscreenCanvas(width, height).getContext("2d");
    g.drawImage(image, 0, 0);
    const pixel = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
    const patch = g.getImageData(612, 612, 26, 26).data;
    return { width, height, alpha: pixel(0, 0)[3], red: pixel(100, 100), blue: pixel(710, 656),
      edge: Array.from(g.getImageData(312, 160, 18, 1).data),
      spread: Math.max(...patch.filter((_, i) => i % 4 === 0)) - Math.min(...patch.filter((_, i) => i % 4 === 0)) };
  }, bytes.toString("base64"));
  expect(result).toMatchObject({ width: 711, height: 657, alpha: 0, edge: enhanced });
  expect(result.red[0]).toBeGreaterThan(190);
  expect(result.blue[2]).toBeGreaterThan(result.blue[0] + 50);
  expect(result.spread).toBeLessThan(10);
  await panel.getByText("Fit image").click();
  expect(await panel.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
});

test("@upscale @error an oversized image never starts the model or silently shrinks", async ({ page }) => {
  const models = [];
  page.on("request", r => { if (/super-resolution|realesr|models\.tooldrawer\.app/.test(r.url())) models.push(r.url()); });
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
  await expect(panel.locator(".readout")).toContainText("Try a smaller crop");
  await expect(panel.getByText("Save PNG")).toHaveCount(0);
  expect(models).toEqual([]);
});

test("@upscale @mobile sample improves fidelity to the original drawer artwork", async ({ page }) => {
  await page.goto("/upscale");
  const panel = page.getByRole("main");
  await panel.getByText("Try a sample").focus();
  await page.keyboard.press("Enter");
  await expect(panel.getByText("Save PNG")).toBeVisible({ timeout: 115000 });
  // The pressed button is gone; focus moves to the result, not the page body.
  await expect(panel.locator(".enlargement")).toBeFocused();
  // The opaque sample keeps the plain well.
  await expect(panel.locator(".enlargement")).not.toHaveClass(/\balpha\b/);
  // One result: compare, zoom, pick a size and save. No Detail slider.
  await expect(panel.getByRole("slider")).toHaveCount(0);
  await expect(panel.getByRole("spinbutton", { name: /Export width/ })).toHaveCount(1);
  for (const name of ["Original", "Enhanced", "View at 100%", "Save PNG"])
    await expect(panel.getByRole("button", { name, exact: true })).toBeVisible();
  const canvas = panel.locator("canvas");
  await canvas.evaluate(async c => {
    const image = new Image();
    image.src = "/art/drawer.webp";
    await image.decode();
    const g = new OffscreenCanvas(c.width, c.height).getContext("2d");
    g.fillStyle = "#c8dce7";
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = "high";
    g.drawImage(image, 0, 0, c.width, c.height);
    window.reference = g.getImageData(0, 0, c.width, c.height).data;
  });
  // PSNR against the original art, and edge strength: mean luma gradient
  // relative to the original's. The compact model restores edges a smooth
  // resize leaves soft; it may invent strokes finer than the small copy holds,
  // which costs some PSNR (held-out LPIPS: docs/model-benchmarks.md).
  const measure = () => canvas.evaluate(c => {
    const pixels = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, ref = window.reference;
    const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    let error = 0, edges = 0, refEdges = 0;
    for (let i = 0; i < pixels.length; i++) if ((i & 3) !== 3) error += (pixels[i] - ref[i]) ** 2;
    for (let y = 0; y < c.height - 1; y++)
      for (let x = 0; x < c.width - 1; x++) {
        const k = (y * c.width + x) * 4;
        edges += Math.abs(luma(pixels, k + 4) - luma(pixels, k)) + Math.abs(luma(pixels, k + 4 * c.width) - luma(pixels, k));
        refEdges += Math.abs(luma(ref, k + 4) - luma(ref, k)) + Math.abs(luma(ref, k + 4 * c.width) - luma(ref, k));
      }
    return { psnr: 10 * Math.log10(255 ** 2 * 3 * c.width * c.height / error), edges: edges / refEdges };
  });
  const enhanced = await measure();
  await panel.getByText("Original", { exact: true }).click();
  const baseline = await measure();
  await test.info().attach("drawer-fidelity.json", { contentType: "application/json",
    body: JSON.stringify({ enhanced, baseline }) });
  expect(Math.abs(1 - enhanced.edges)).toBeLessThan(Math.abs(1 - baseline.edges));
  expect(enhanced.psnr).toBeGreaterThan(baseline.psnr - 2);
});
