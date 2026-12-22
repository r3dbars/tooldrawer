import { test, expect, download } from "./fixture.mjs";

// Homepage demo links open a standalone tool with #example. Run the real local
// model on the promised sample and check the PNG the visitor actually saves.

// Decode PNG bytes in the browser and count fully transparent and opaque pixels.
async function inspect(page, bytes) {
  return page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const { width, height } = bitmap;
    const g = new OffscreenCanvas(width, height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    const data = g.getImageData(0, 0, width, height).data;
    let clear = 0, solid = 0, outside = 0, faint = 0, full = 0, near = 0, lowEdge = 0, highEdge = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] === 0) clear++;
      else if (data[i] >= 250) solid++;
      if (data[i] > 0 && data[i] < 5) faint++;
      if (data[i] > 250 && data[i] < 255) near++;
      if (data[i] === 255) full++;
      // Soft edges just inside each snap point must survive.
      if (data[i] >= 5 && data[i] < 30) lowEdge++;
      if (data[i] > 200 && data[i] <= 250) highEdge++;
      // The single flower fits inside the central square. A cutout that
      // retains the scenery can still contain plenty of transparent pixels.
      const x = (i >> 2) % width;
      if (Math.abs(x - width / 2) > height / 2 && data[i] > 32) outside++;
    }
    return { width, height, clear, solid, outside, faint, full, near, lowEdge, highEdge, total: width * height };
  }, bytes.toString("base64"));
}

// Read the sample's real dimensions from the served asset.
async function size(page, path) {
  return page.evaluate(async path => {
    const res = await fetch(path);
    if (!res.ok) throw Error(path + " " + res.status);
    const bitmap = await createImageBitmap(await res.blob());
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  }, path);
}

function png(bytes) {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test("@cutout @example the daisy sample saves a real transparent cutout", { tag: "@required" }, async ({ page }) => {
  test.setTimeout(200_000);
  await page.goto("/cutout#example");
  const main = page.getByRole("main").filter({ visible: true });
  await expect(main).toHaveAttribute("data-panel", "cutout");
  const source = await size(page, "/examples/daisy.png");
  expect(source.width).toBeGreaterThan(0);
  const sample = main.getByRole("button", { name: "Cut out the daisy sample", exact: true });
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/daisy.png");
  await sample.click();
  expect((await fetched).status()).toBe(200);
  const save = main.getByRole("button", { name: "Save transparent PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 150_000 });
  const bytes = await download(page, save, /-cutout\.png$/);
  const header = png(bytes);
  const result = await inspect(page, bytes);
  expect(result).toMatchObject(header);
  expect(result.clear, "transparent background pixels").toBeGreaterThan(result.total * 0.55);
  expect(result.solid, "opaque daisy pixels").toBeGreaterThan(result.total * 0.15);
  expect(result.outside, "background outside the flower").toBeLessThan(result.total * 0.001);
  // The model's mask stops at 254 and leaves a faint 1 to 4 behind the subject.
  expect(result.faint, "faint background pixels").toBe(0);
  expect(result.near, "nearly opaque pixels left at 251 to 254").toBe(0);
  expect(result.full, "fully opaque daisy pixels").toBeGreaterThan(result.total * 0.15);
  expect(result.lowEdge, "soft edge pixels at alpha 5 to 29").toBeGreaterThan(result.total * 0.0005);
  expect(result.highEdge, "soft edge pixels at alpha 201 to 250").toBeGreaterThan(result.total * 0.0005);
});

// Draw a synthetic photo: a round orange subject on a soft blue-green backdrop,
// or on nothing at all for a PNG that is already transparent.
async function photo(page, width, height, clear = false) {
  const base64 = await page.evaluate(async ([width, height, clear]) => {
    const c = new OffscreenCanvas(width, height), g = c.getContext("2d");
    const sky = g.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#9cc9e8");
    sky.addColorStop(1, "#5f9c6b");
    g.fillStyle = sky;
    if (!clear) g.fillRect(0, 0, width, height);
    const r = Math.min(width, height) * 0.3;
    g.fillStyle = "#e8742c";
    g.beginPath();
    g.arc(width / 2, height / 2, r, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#3b2a1a";
    g.fillRect(width / 2 - r * 0.08, height / 2 + r * 0.9, r * 0.16, r * 0.6);
    const blob = await c.convertToBlob(clear ? { type: "image/png" } : { type: "image/jpeg", quality: 0.9 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, [width, height, clear]);
  const type = clear ? "png" : "jpeg";
  return { name: `photo-${width}x${height}.${clear ? "png" : "jpg"}`, mimeType: "image/" + type, buffer: Buffer.from(base64, "base64") };
}

test("@cutout a PNG that is already transparent stays clear where it was clear", async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto("/cutout");
  const main = page.getByRole("main").filter({ visible: true });
  const input = await photo(page, 640, 480, true);
  await main.locator('input[type="file"]').setInputFiles(input);
  const save = main.getByRole("button", { name: "Save transparent PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 200_000 });
  const bytes = await download(page, save, /-cutout\.png$/);
  const result = await page.evaluate(async ([a, b]) => {
    const read = async base64 => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob(), { premultiplyAlpha: "none" });
      const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      g.drawImage(bitmap, 0, 0);
      return g.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const [before, after] = [await read(a), await read(b)];
    let leaked = 0, kept = 0;
    for (let i = 3; i < before.length; i += 4) {
      if (before[i] === 0 && after[i] > 0) leaked++;
      if (before[i] === 255 && after[i] === 255) kept++;
    }
    return { leaked, kept, length: after.length, expected: before.length };
  }, [input.buffer.toString("base64"), bytes.toString("base64")]);
  expect(result.length, "same size").toBe(result.expected);
  expect(result.leaked, "pixels made visible where the PNG was clear").toBe(0);
  expect(result.kept, "opaque subject pixels").toBeGreaterThan(640 * 480 * 0.15);
});

test("@cutout a 12 MP phone photo keeps its size and a larger one says it was reduced", async ({ page }) => {
  test.setTimeout(400_000);
  await page.goto("/cutout");
  const main = page.getByRole("main").filter({ visible: true });
  await expect(main).toHaveAttribute("data-panel", "cutout");
  const save = main.getByRole("button", { name: "Save transparent PNG", exact: true });
  await main.locator('input[type="file"]').setInputFiles(await photo(page, 4032, 3024));
  await expect(save).toBeEnabled({ timeout: 200_000 });
  await expect(main.getByText(/^Saved at /)).toHaveCount(0);
  expect(png(await download(page, save, /-cutout\.png$/))).toEqual({ width: 4032, height: 3024 });

  await main.getByRole("button", { name: "Start over", exact: true }).click();
  await main.locator('input[type="file"]').setInputFiles(await photo(page, 5200, 2600));
  await expect(main.getByText("Saved at 4096 × 2048. Your photo is 5200 × 2600.", { exact: true })).toBeVisible({ timeout: 200_000 });
  expect(png(await download(page, save, /-cutout\.png$/))).toEqual({ width: 4096, height: 2048 });
});

for (const [route, file, label] of [
  ["/upscale", "macaw.webp", "Try a sample"],
  ["/upscale#example", "butterfly.png", "Upscale the butterfly sample"],
]) test(`@upscale @example ${file} saves a 4x PNG`, { tag: "@required" }, async ({ page }) => {
  test.setTimeout(200_000);
  await page.goto(route);
  const main = page.getByRole("main").filter({ visible: true });
  await expect(main).toHaveAttribute("data-panel", "upscale");
  const source = await size(page, "/examples/" + file);
  expect(Math.max(source.width, source.height), "within the upscaler budget").toBeLessThanOrEqual(1024);
  expect(source.width * source.height).toBeLessThanOrEqual(600_000);
  const sample = main.getByRole("button", { name: label, exact: true });
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/" + file);
  await sample.click();
  expect((await fetched).status()).toBe(200);
  const save = main.getByRole("button", { name: "Save PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 150_000 });
  if (file === "macaw.webp") {
    const split = main.getByRole("slider", { name: "Compare original and enhanced" });
    await expect(split).toHaveAttribute("aria-valuenow", "50");
    await main.getByRole("button", { name: "Zoom in" }).click();
    const frame = main.locator(".compare-frame");
    await expect(frame).toHaveClass(/magnified/);
    await frame.scrollIntoViewIfNeeded();
    const box = await frame.boundingBox();
    const drag = async (start, end) => {
      await page.mouse.move(box.x + box.width * start, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * end, box.y + box.height / 2, { steps: 6 });
      await page.mouse.up();
    };
    await drag(.5, .75);
    await expect(split).toHaveAttribute("aria-valuenow", "75");
    await drag(.2, .35);
    const transforms = await frame.locator("canvas").evaluateAll(nodes => nodes.map(n => getComputedStyle(n).transform));
    expect(transforms).toHaveLength(2);
    expect(transforms[0]).toBe(transforms[1]);
    expect(transforms[0]).toMatch(/^matrix\(2, 0, 0, 2, [1-9]/);
    await split.press("End");
    await expect(split).toHaveAttribute("aria-valuenow", "100");
  }
  const bytes = await download(page, save, file === "macaw.webp" ? /^macaw-upscaled\.png$/ : /^butterfly-upscaled\.png$/);
  const expected = { width: source.width * 4, height: source.height * 4 };
  expect(png(bytes)).toEqual(expected);
  const result = await inspect(page, bytes);
  expect(result).toMatchObject(expected);
  expect(result.solid, "visible sample pixels").toBeGreaterThan(0);
});

// Draw a plain studio shot: one round orange object on a light backdrop.
async function studioShot(page, width, height) {
  const base64 = await page.evaluate(async ([width, height]) => {
    const c = new OffscreenCanvas(width, height), g = c.getContext("2d");
    g.fillStyle = "#d9e2e7";
    g.fillRect(0, 0, width, height);
    g.fillStyle = "#e0662a";
    g.beginPath();
    g.arc(width / 2, height / 2, Math.min(width, height) * 0.3, 0, Math.PI * 2);
    g.fill();
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  }, [width, height]);
  return { name: `shot-${width}x${height}.png`, mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
}

// The upscaler shrinks anything over 1,024 px first, so its result could be
// smaller than the cutout. The handoff appears only up to 1,024 px.
test("@cutout @upscale Upscale is offered only for a cutout up to 1,024 px", async ({ page }) => {
  test.setTimeout(400_000);
  await page.goto("/cutout");
  const main = page.getByRole("main").filter({ visible: true });
  await expect(main).toHaveAttribute("data-panel", "cutout");
  const save = main.getByRole("button", { name: "Save transparent PNG", exact: true });
  const upscale = main.getByRole("button", { name: /upscale transparent PNG$/i });
  for (const [width, height, label] of [
    [1025, 400, null],
    [1024, 768, "Resize to 894 × 670 and upscale transparent PNG"],
    [1600, 1200, null],
    [640, 480, "Upscale transparent PNG"],
  ]) {
    await main.locator('input[type="file"]').setInputFiles(await studioShot(page, width, height));
    await expect(save).toBeEnabled({ timeout: 200_000 });
    if (label) await expect(upscale, `${width} x ${height}`).toHaveText(label);
    else await expect(upscale, `${width} x ${height}`).toHaveCount(0);
    await main.getByRole("button", { name: "Start over", exact: true }).click();
    await expect(save).toHaveCount(0);
  }
});
