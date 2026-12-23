// The Detail slider redraws the enlarged photo in slices so the thumb keeps moving. What it
// ends on, and what Save writes, must match the slider exactly.
import test from "node:test";
import assert from "node:assert/strict";
import { setHostSave } from "../src/tools/controls.js";
import { upscale } from "../src/tools/photos.js";

const W = 8, H = 6;
class El {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], style: { setProperty() {} }, attributes: {}, listeners: {},
      value: "", disabled: false, validity: { valid: true }, classList: { toggle() { return false; } } });
  }
  get valueAsNumber() { return Number(this.value); }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  contains() { return false; }
  getContext() {
    // A photo with a see-through column.
    const filled = (w, h) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => i % 4 < 3 ? (i * 7) % 256 : (i >> 2) % w === 3 ? 90 : 255);
    return {
      drawImage() {},
      getImageData: (x, y, width, height) => ({ width, height, data: filled(width, height) }),
      createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image) => { this.pixels = image.data.slice(); this.puts = (this.puts || 0) + 1; },
    };
  }
  toBlob(done) { done(new Blob([this.pixels], { type: "image/png" })); }
}

test("the Detail slider skips passed positions and Save waits for the one it shows", async (t) => {
  const kept = Object.fromEntries(["document", "createImageBitmap", "Worker", "__SITE_BUILD__"].map((k) => [k, globalThis[k]]));
  const clock = performance.now, urls = [URL.createObjectURL, URL.revokeObjectURL];
  t.after(() => {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    performance.now = clock;
    setHostSave(undefined);
    [URL.createObjectURL, URL.revokeObjectURL] = urls;
  });
  globalThis.__SITE_BUILD__ = true;
  globalThis.document = { createElement: (tag) => new El(tag), body: { append() {} }, getElementById: () => null, querySelector: () => null };
  globalThis.createImageBitmap = async () => ({ width: W, height: H, close() {} });
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  let file;
  const steps = [];
  setHostSave(async (blob, name) => {
    steps.push("save");
    file = [name, new Uint8ClampedArray(await blob.arrayBuffer())];
    return true;
  });
  const rgb = Uint8ClampedArray.from({ length: W * H * 48 }, (_, i) => (i * 13) % 256);
  globalThis.Worker = class {
    postMessage() { queueMicrotask(() => this.onmessage({ data: { result: rgb } })); }
    terminate() {}
  };
  // Every look at the clock is 10 ms later, so each slice ends with a turn for the page.
  let now = 0;
  performance.now = () => (now += 10);

  let shown;
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal, status() {}, measure() {},
    exportReady() { steps.push("ready"); },
    show(...nodes) { shown = nodes; }, run: (work) => work(ctx), cleanup() {} };
  await upscale(ctx, { size: 500, name: "kite.png" });
  const [comparison, detail, , , saves] = shown;
  const photo = comparison.children[0].children[1].children[0];
  const slider = detail.children[0], save = saves.children[0];
  const { data: base } = photo.getContext().getImageData(0, 0, W * 4, H * 4);
  const expected = (amount) => {
    const out = new Uint8ClampedArray(base.length);
    for (let k = 0, i = 0; k < base.length; k += 4) {
      const weight = amount * base[k + 3] / 255;
      for (let c = 0; c < 3; c++) out[k + c] = base[k + c] + weight * (rgb[i++] - base[k + c]);
      out[k + 3] = base[k + 3];
    }
    return out;
  };
  assert.deepEqual(photo.pixels, expected(1), "opens at full detail");
  assert.match(shown[2].textContent, /check small text\. Lower Detail if letters change/);

  const puts = photo.puts;
  for (const value of ["80", "55", "20", "35"]) {
    slider.value = value;
    slider.oninput();
  }
  assert.equal(photo.puts, puts, "moving the thumb redraws nothing before the page has had a turn");
  await save.onclick();
  assert.deepEqual(file, ["kite-upscaled.png", expected(0.35)], "the file has the detail the slider shows");
  assert.deepEqual(steps, ["ready", "save"], "the host confirms the save after the export step has finished");
  assert.deepEqual(photo.pixels, expected(0.35));
  assert.equal(photo.puts, puts + 2, "one pass in progress and one for the last position");
});
