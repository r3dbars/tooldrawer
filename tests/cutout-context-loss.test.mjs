import test from "node:test";
import assert from "node:assert/strict";
import { checkReports } from "./reports.mjs";
import { cutout } from "../src/tools/local-vision.js";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";

test("CPU fallback reads the original after a reset while choosing a GPU", async t => {
  checkReports(t, "cutout");
  const controller = new AbortController();
  const photo = Uint8Array.of(10, 20, 30, 255, 9, 8, 7, 135);
  const pack = pixels => new Blob([encodePng(2, 1, pixels)], { type: "image/png" });
  const read = async blob => parsePng(Buffer.from(await blob.arrayBuffer()));
  let original, input;
  class Canvas extends EventTarget {
    getContext() { return { drawImage: image => { this.pixels = image.pixels.slice(); } }; }
    toBlob(done) {
      input = pack(this.pixels);
      done(input);
      controller.abort(); // Stop before inference.
    }
  }
  const gpu = { async requestAdapter() {
    original.pixels.fill(0);
    original.dispatchEvent(new Event("contextlost"));
    original.dispatchEvent(new Event("contextrestored"));
    return null;
  } };
  const env = {
    __SITE_BUILD__: true, navigator: { userAgent: "Chrome/140", gpu },
    document: { createElement: () => (original = new Canvas()) },
    createImageBitmap: read, OffscreenCanvas: undefined,
  };
  for (const [key, value] of Object.entries(env)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const job = { tool: { id: "cutout" }, signal: controller.signal };
  await assert.rejects(cutout(job, pack(photo)), { name: "AbortError" });
  assert.deepEqual((await read(input)).pixels, photo);
});
