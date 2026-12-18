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
    let clear = 0, solid = 0, outside = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] === 0) clear++;
      else if (data[i] >= 250) solid++;
      // The single flower fits inside the central square. A cutout that
      // retains the scenery can still contain plenty of transparent pixels.
      const x = (i >> 2) % width;
      if (Math.abs(x - width / 2) > height / 2 && data[i] > 32) outside++;
    }
    return { width, height, clear, solid, outside, total: width * height };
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

test("@cutout @example the daisy sample saves a real transparent cutout", async ({ page }) => {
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
  const bytes = await download(page, save, /^cutout\.png$/);
  const header = png(bytes);
  const result = await inspect(page, bytes);
  expect(result).toMatchObject(header);
  expect(result.clear, "transparent background pixels").toBeGreaterThan(result.total * 0.55);
  expect(result.solid, "opaque daisy pixels").toBeGreaterThan(result.total * 0.15);
  expect(result.outside, "background outside the flower").toBeLessThan(result.total * 0.001);
});

test("@upscale @example the butterfly sample saves a 3x PNG", async ({ page }) => {
  test.setTimeout(200_000);
  await page.goto("/upscale#example");
  const main = page.getByRole("main").filter({ visible: true });
  await expect(main).toHaveAttribute("data-panel", "upscale");
  const source = await size(page, "/examples/butterfly.png");
  expect(Math.max(source.width, source.height), "within the upscaler budget").toBeLessThanOrEqual(1024);
  expect(source.width * source.height).toBeLessThanOrEqual(600_000);
  const sample = main.getByRole("button", { name: "Upscale the butterfly sample", exact: true });
  const fetched = page.waitForResponse(r => new URL(r.url()).pathname === "/examples/butterfly.png");
  await sample.click();
  expect((await fetched).status()).toBe(200);
  const save = main.getByRole("button", { name: "Save PNG", exact: true });
  await expect(save).toBeEnabled({ timeout: 150_000 });
  const bytes = await download(page, save, /^enlarged-3x\.png$/);
  const expected = { width: source.width * 3, height: source.height * 3 };
  expect(png(bytes)).toEqual(expected);
  const result = await inspect(page, bytes);
  expect(result).toMatchObject(expected);
  expect(result.solid, "visible butterfly pixels").toBeGreaterThan(0);
});
