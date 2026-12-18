import { test, expect, download } from "./fixture.mjs";

// Grab Anything with real local models and a synthetic photo whose geometry is known:
// an orange disc touching a blue tile on a striped backdrop, each with a soft shadow.
const W = 800, H = 600;
const DISC = { x: 300, y: 320, r: 120 };
const TILE = { x: 425, y: 230, w: 220, h: 190 };
const main = (page) => page.getByRole("main");
const button = (page, name) => main(page).getByRole("button", { name, exact: true });

async function scene(page) {
  const { png, rgba } = await page.evaluate(async ({ W, H, DISC, TILE }) => {
    const c = new OffscreenCanvas(W, H), g = c.getContext("2d");
    for (let y = 0; y < H; y += 24) {
      g.fillStyle = (y / 24) % 2 ? "#d8cfbf" : "#cfc4b1";
      g.fillRect(0, y, W, 24);
    }
    g.filter = "blur(10px)";
    g.fillStyle = "rgba(0,0,0,.25)";
    g.beginPath();
    g.arc(DISC.x + 12, DISC.y + 14, DISC.r, 0, Math.PI * 2);
    g.fill();
    g.fillRect(TILE.x + 12, TILE.y + 14, TILE.w, TILE.h);
    g.filter = "none";
    const tile = g.createLinearGradient(TILE.x, TILE.y, TILE.x + TILE.w, TILE.y + TILE.h);
    tile.addColorStop(0, "#4b78d8");
    tile.addColorStop(1, "#1f3f8f");
    g.fillStyle = tile;
    g.fillRect(TILE.x, TILE.y, TILE.w, TILE.h);
    const disc = g.createRadialGradient(DISC.x - 40, DISC.y - 40, 8, DISC.x, DISC.y, DISC.r);
    disc.addColorStop(0, "#ffc27a");
    disc.addColorStop(1, "#d4511f");
    g.fillStyle = disc;
    g.beginPath();
    g.arc(DISC.x, DISC.y, DISC.r, 0, Math.PI * 2);
    g.fill();
    const rgba = g.getImageData(0, 0, W, H).data;
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
    const b64 = (a) => {
      let s = "";
      for (let i = 0; i < a.length; i += 32768) s += String.fromCharCode(...a.subarray(i, i + 32768));
      return btoa(s);
    };
    return { png: b64(bytes), rgba: b64(rgba) };
  }, { W, H, DISC, TILE });
  return { png: Buffer.from(png, "base64"), rgba: Buffer.from(rgba, "base64") };
}

async function decode(page, bytes) {
  const { width, height, data } = await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob(), {
      premultiplyAlpha: "none", colorSpaceConversion: "none",
    });
    const g = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    const rgba = g.getImageData(0, 0, bitmap.width, bitmap.height).data;
    let s = "";
    for (let i = 0; i < rgba.length; i += 32768) s += String.fromCharCode(...rgba.subarray(i, i + 32768));
    return { width: bitmap.width, height: bitmap.height, data: btoa(s) };
  }, bytes.toString("base64"));
  return { width, height, rgba: Buffer.from(data, "base64") };
}

// Compare the exported cutout with the known shape and the original pixels.
function check(out, original, inside) {
  expect([out.width, out.height]).toEqual([W, H]);
  let hit = 0, union = 0, changed = 0, opaque = 0;
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, a = out.rgba[i + 3], want = inside(x, y), got = a >= 128;
      if (want && got) hit++;
      if (want || got) union++;
      if (a === 255) {
        opaque++;
        if (out.rgba[i] !== original[i] || out.rgba[i + 1] !== original[i + 1] || out.rgba[i + 2] !== original[i + 2]) changed++;
      }
    }
  expect(opaque).toBeGreaterThan(1000);
  expect(changed, "pixels inside the mask keep their original colour").toBe(0);
  return hit / union;
}
const inDisc = (x, y) => (x - DISC.x) ** 2 + (y - DISC.y) ** 2 <= DISC.r ** 2;
const inTile = (x, y) => !inDisc(x, y) && x >= TILE.x && x < TILE.x + TILE.w && y >= TILE.y && y < TILE.y + TILE.h;

async function tap(page, x, y) {
  const picker = main(page).locator(".visual-touch");
  const box = await picker.boundingBox();
  await page.mouse.click(box.x + (x / W) * box.width, box.y + (y / H) * box.height);
  await expect(button(page, "Save transparent PNG")).toBeVisible({ timeout: 180_000 });
}

test("@grab EdgeTAM lifts one of two touching objects, keeps its pixels and answers a second tap quickly", async ({ page }) => {
  test.setTimeout(300_000);
  const models = [];
  page.on("request", (r) => /huggingface\.co\/.+\/resolve\//.test(r.url()) && models.push(r.url()));
  await page.goto("/grab");
  const { png, rgba } = await scene(page);
  await main(page).locator("input[type=file]").setInputFiles({ name: "scene.png", mimeType: "image/png", buffer: png });
  await expect(main(page).locator(".visual-touch")).toBeVisible();

  let start = Date.now();
  await tap(page, DISC.x, DISC.y);
  const cold = Date.now() - start;
  const disc = check(await decode(page, await download(page, button(page, "Save transparent PNG"), /\.png$/)), rgba, inDisc);
  expect(disc, "disc IoU").toBeGreaterThan(0.95);
  expect(models.some((u) => u.includes("EdgeTAM-ONNX"))).toBe(true);
  expect(models.some((u) => u.includes("MagicTouch"))).toBe(false);

  // Pick the other object on the same photo: only the prompt decoder runs again.
  const fetched = models.length;
  await button(page, "Choose another").click();
  start = Date.now();
  await tap(page, TILE.x + TILE.w * 0.7, TILE.y + TILE.h * 0.5);
  const warm = Date.now() - start;
  const tile = check(await decode(page, await download(page, button(page, "Save transparent PNG"), /\.png$/)), rgba, inTile);
  expect(tile, "tile IoU").toBeGreaterThan(0.9);
  expect(models.length, "no second download").toBe(fetched);
  test.info().annotations.push({ type: "timing", description: `first tap ${cold} ms, second tap ${warm} ms` });
  expect(warm).toBeLessThan(cold / 2);
});

test("@grab falls back to MagicTouch when EdgeTAM cannot start", async ({ page }) => {
  test.setTimeout(300_000);
  const models = [];
  page.on("request", (r) => /huggingface\.co\/.+\/resolve\//.test(r.url()) && models.push(r.url()));
  // The ONNX runtime never arrives, as on a device where it cannot load.
  await page.route(/onnxruntime-web@/, (route) => route.abort("blockedbyclient"));
  await page.goto("/grab");
  const { png, rgba } = await scene(page);
  await main(page).locator("input[type=file]").setInputFiles({ name: "scene.png", mimeType: "image/png", buffer: png });
  await tap(page, DISC.x, DISC.y);
  const disc = check(await decode(page, await download(page, button(page, "Save transparent PNG"), /\.png$/)), rgba, inDisc);
  expect(disc, "disc IoU").toBeGreaterThan(0.8);
  expect(models.some((u) => u.includes("MagicTouch"))).toBe(true);
});
