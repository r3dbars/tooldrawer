// Image Upscaler panel: the website has Export width and no Detail slider. Chat
// adjusts the 4× RGB image, so its slider skips passed positions and Save
// waits for the one it shows.
import test from "node:test";
import assert from "node:assert/strict";
import { setHostSave } from "../src/tools/controls.js";
import { upscale } from "../src/tools/photos.js";

const W = 8, H = 6;
class El {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], style: { setProperty() {} }, attributes: {}, listeners: {},
      value: "", disabled: false, classList: { toggle() { return false; } } });
  }
  get valueAsNumber() { return Number(this.value); }
  get validity() {
    if (this.type !== "number") return { valid: true };
    const n = this.value === "" ? NaN : Number(this.value);
    const min = this.min == null || this.min === "" ? -Infinity : Number(this.min);
    const max = this.max == null || this.max === "" ? Infinity : Number(this.max);
    return { valid: Number.isFinite(n) && n >= min && n <= max };
  }
  append(...nodes) { this.children.push(...nodes); }
  focus() { document.activeElement = this; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  contains(node) { return this.children.includes(node); }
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
  toBlob(done) { done(new Blob([this.pixels ?? new Uint8Array([1, 2, 3])], { type: "image/png" })); }
}

function inputs(nodes) {
  return nodes.flatMap((n) => (n && typeof n === "object"
    ? [...(n.tagName === "INPUT" ? [n] : []), ...inputs(n.children || [])]
    : []));
}

async function mount(t, { site, result }) {
  const kept = Object.fromEntries(["document", "createImageBitmap", "Worker", "__SITE_BUILD__"].map((k) => [k, globalThis[k]]));
  const clock = performance.now, urls = [URL.createObjectURL, URL.revokeObjectURL];
  t.after(() => {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    performance.now = clock;
    setHostSave(undefined);
    [URL.createObjectURL, URL.revokeObjectURL] = urls;
  });
  if (site) globalThis.__SITE_BUILD__ = true;
  else delete globalThis.__SITE_BUILD__;
  globalThis.document = { createElement: (tag) => new El(tag), body: { append() {} }, getElementById: () => null, querySelector: () => null };
  globalThis.createImageBitmap = async () => ({ width: W, height: H, close() {} });
  URL.createObjectURL = () => "blob:mock";
  URL.revokeObjectURL = () => {};
  const steps = [];
  let file;
  setHostSave(async (blob, name) => {
    steps.push("save");
    file = [name, new Uint8ClampedArray(await blob.arrayBuffer())];
    return true;
  });
  globalThis.Worker = class {
    postMessage() { queueMicrotask(() => this.onmessage({ data: { result } })); }
    terminate() {}
  };
  let now = 0;
  performance.now = () => (now += 10);

  let shown;
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal, status() {}, measure() {},
    exportReady() { steps.push("ready"); },
    show(...nodes) { shown = nodes; }, run: (work) => work(ctx), cleanup() {} };
  await upscale(ctx, { size: 500, name: "kite.png" });
  return { shown, file: () => file, steps, fields: inputs(shown) };
}

const rgb = Uint8ClampedArray.from({ length: W * H * 48 }, (_, i) => (i * 13) % 256);

function blendExpected(base, amount) {
  const out = new Uint8ClampedArray(base.length);
  for (let k = 0, i = 0; k < base.length; k += 4) {
    const weight = amount * base[k + 3] / 255;
    for (let c = 0; c < 3; c++) out[k + c] = base[k + c] + weight * (rgb[i++] - base[k + c]);
    out[k + 3] = base[k + 3];
  }
  return out;
}

test("the website upscaler has Export width and no Detail slider, and Save writes the enhanced PNG", async (t) => {
  const { shown, file, steps, fields } = await mount(t, { site: true, result: rgb });
  const [comparison, note, dimensions, saves] = shown;
  const photo = comparison.children[0].children[1].children[0];
  const widthField = dimensions.children[0], heightLabel = dimensions.children[1], save = saves.children[0];
  const { data: base } = photo.getContext().getImageData(0, 0, W * 4, H * 4);
  const full = blendExpected(base, 1);

  assert.deepEqual(fields.map((n) => n.type), ["number"], "Export width is the only field: no Detail slider");
  assert.equal(widthField.type, "number");
  assert.equal(Number(widthField.value), W * 4);
  assert.match(note.textContent, /^Zoom in to check small text\.$/);
  assert.doesNotMatch(note.textContent, /Detail/);
  assert.deepEqual(photo.pixels, full, "opens at the Real-ESRGAN result");

  widthField.value = "0";
  widthField.oninput();
  assert.equal(save.disabled, true, "Save PNG is off while Export width is invalid");
  assert.equal(heightLabel.textContent, "1–" + (W * 4) + " px");

  widthField.value = String(W * 4);
  widthField.oninput();
  assert.equal(save.disabled, false);
  assert.equal(heightLabel.textContent, "× " + (H * 4) + " px");

  await save.onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", full], "the file is the enhanced image at 4×");
  assert.deepEqual(steps, ["ready", "save"], "the host confirms the save after the export step has finished");

  widthField.value = "16";
  widthField.oninput();
  assert.equal(save.disabled, false);
  assert.equal(heightLabel.textContent, "× 12 px");
  await save.onclick();
  assert.equal(file()[0], "kite-upscaled.png");
  assert.deepEqual(steps, ["ready", "save", "ready", "save"]);
  widthField.listeners.change();
});

test("comparison hands keyboard focus to the divider when zoom disables the pressed button", async t => {
  const { shown: [comparison] } = await mount(t, { site: true, result: rgb });
  const [frame, toolbar] = comparison.children;
  const divider = frame.children.at(-1);
  const [minus, , plus, fit] = toolbar.children;
  document.hasFocus = () => true;
  plus.focus();
  plus.onclick();
  plus.onclick();
  assert.equal(document.activeElement, plus);
  plus.onclick();
  assert.equal(plus.disabled, true);
  assert.equal(document.activeElement, divider);
  document.activeElement.onkeydown({ key: "ArrowRight", preventDefault() {} });
  assert.equal(divider.attributes["aria-valuenow"], "52");
  fit.focus();
  fit.onclick();
  assert.equal(document.activeElement, divider);
  plus.onclick();
  minus.focus();
  minus.onclick();
  assert.equal(document.activeElement, divider);
  assert.equal(frame.attributes.role, "group");
  assert.equal(frame.attributes["aria-label"], "Image comparison");
  assert.match(divider.attributes["aria-description"], /Shift/);
});

test("the chat Detail slider skips passed positions and Save waits for the one it shows", async (t) => {
  const { shown, file, steps, fields } = await mount(t, { site: false, result: rgb });
  const [, viewport, detail, note, , saves] = shown;
  const photo = viewport.children[0];
  const slider = detail.children[0], save = saves.children[1];
  const { data: base } = photo.getContext().getImageData(0, 0, W * 4, H * 4);
  const expected = (amount) => blendExpected(base, amount);

  assert.deepEqual(fields.map((n) => n.type), ["range", "number"]);
  assert.match(note.textContent, /Check fine edges and lettering at full size\. Lower Detail if letters change/);
  assert.equal(Number(slider.value), 50);
  assert.deepEqual(photo.pixels, expected(0.5), "opens at the chat default");

  const puts = photo.puts;
  for (const value of ["80", "55", "20", "35"]) {
    slider.value = value;
    slider.oninput();
  }
  assert.equal(photo.puts, puts, "moving the thumb redraws nothing before the page has had a turn");
  await save.onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", expected(0.35)], "the file has the detail the slider shows");
  assert.deepEqual(steps, ["ready", "save"], "the host confirms the save after the export step has finished");
  assert.deepEqual(photo.pixels, expected(0.35));
  assert.equal(photo.puts, puts + 2, "one pass in progress and one for the last position");
});
