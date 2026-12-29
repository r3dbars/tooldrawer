import { readFile, writeFile } from "node:fs/promises";
import { pinnedRuntime } from "../../../scripts/qa/runtime-replay.mjs";
import { webUpscaler } from "../../../src/tools/real-upscale.js";
import { capture } from "../capture-metrics.mjs";
import { download, expect, localMedia, test } from "../fixture.mjs";
import { openPanel } from "./media-inference.mjs";

// The installed video runtime differs from the upscaler's. Serve only the exact
// verified version each photo worker asks for. Anything else fails the test by
// name, before a model runs on it.
export async function routeImageRuntime(page) {
  await page.route(/^https:\/\/(?:cdn|fastly)\.jsdelivr\.net\//, async route => {
    const { pathname } = new URL(route.request().url());
    return route.fulfill({
      body: await pinnedRuntime(pathname),
      headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" },
      contentType: pathname.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    });
  });
}

export async function imageTool(page, request, tool, panel) {
  // Exercise the tiled CPU implementations even on WebGPU-capable desktops.
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined }));
  await capture(page);
  await routeImageRuntime(page);
  const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  await page.route("https://tooldrawer.app/art/**", route => localMedia(route) ?? route.abort());
  // The before and after view comes from this build too, when the panel asks for it.
  await page.route("https://tooldrawer.app/tool-local-*.js", route => localMedia(route) ?? route.abort());
  // The panel upscaler uses the same mirrored Real-ESRGAN file as the website.
  const sha = webUpscaler.object.match(/\/([0-9a-f]{64})\.bin$/)?.[1];
  const file = "dist/qa-models/" + sha + ".bin";
  await page.route(webUpscaler.object + ".gz", route => route.fulfill({ headers, path: file }));
  await page.route(webUpscaler.object, route => route.fulfill({ headers, path: file }));
  await page.route(webUpscaler.url, route => route.fulfill({ headers, path: file }));

  const scope = panel ? await openPanel(page, request, tool) : page;
  if (!panel) await page.goto("/" + tool + "?td_probe=audit");
  const root = scope.locator(`main[data-panel="${tool}"]`);
  const button = name => root.getByRole("button", { name, exact: true });
  let sequence = 0;
  async function save(label, name) {
    if (!panel) return download(page, button(label), new RegExp("^" + RegExp.escape(name) + "$"));
    await page.evaluate(() => { window.received = null; });
    await button(label).click();
    await scope.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    const file = await (await page.waitForFunction(() => window.received)).jsonValue();
    expect(file.uri.split("/").pop()).toBe(name);
    const path = test.info().outputPath(++sequence + "-" + name);
    await writeFile(path, Buffer.from(file.blob, "base64"));
    await test.info().attach(name, { path, contentType: "image/png" });
    return readFile(path);
  }
  return { root, button, save };
}

// Freeze the preview before pressing Save. Only composite or resize it when
// the user explicitly chose a background or an export width.
export async function matchPreview(canvas, save, { background, width } = {}) {
  const snapshot = await canvas.evaluateHandle((c, { background, width }) => {
    const w = width ?? c.width, h = Math.round(w * c.height / c.width);
    if (!background && !width) return c.getContext("2d").getImageData(0, 0, w, h);
    const reference = document.createElement("canvas");
    reference.width = w;
    reference.height = h;
    const g = reference.getContext("2d");
    if (background) {
      g.fillStyle = background;
      g.fillRect(0, 0, w, h);
    }
    g.imageSmoothingQuality = "high";
    g.drawImage(c, 0, 0, w, h);
    return g.getImageData(0, 0, w, h);
  }, { background, width });
  try {
    const bytes = await save();
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    const result = await snapshot.evaluate(async (expected, base64) => {
      const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([raw], { type: "image/png" }));
      const { width, height } = image;
      const ctx = new OffscreenCanvas(width, height).getContext("2d");
      ctx.drawImage(image, 0, 0);
      image.close();
      const pixels = ctx.getImageData(0, 0, width, height).data;
      // Chrome can read the same translucent green as 212 or 213 at
      // alpha 6. Both are exactly 5 in the canvas's premultiplied bytes.
      // Require identical alpha and identical visible RGB at every pixel.
      const i = pixels.findIndex((v, i) => {
        if (v === expected.data[i]) return false;
        const alpha = pixels[i | 3];
        return i % 4 === 3 || Math.round(v * alpha / 255) !== Math.round(expected.data[i] * alpha / 255);
      });
      return {
        size: [width, height], expectedSize: [expected.width, expected.height],
        mismatch: i < 0 ? null : {
          x: (i >> 2) % width, y: Math.floor(i / 4 / width), channel: "RGBA"[i % 4],
          actual: pixels[i], expected: expected.data[i],
        },
        center: pixels[4 * ((height >> 1) * width + (width >> 1)) + 3],
        corner: pixels[3],
      };
    }, bytes.toString("base64"));
    expect(result.size).toEqual(result.expectedSize);
    expect(result.mismatch, "First saved pixel differing from preview").toBeNull();
    return result;
  } finally {
    await snapshot.dispose();
  }
}
