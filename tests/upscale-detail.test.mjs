// Image Upscaler panel: the website has Export width and no Detail slider. Chat
// adjusts the 4× RGB image, so its slider skips passed positions and Save
// waits for the one it shows.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { checkReports } from "./reports.mjs";
import { setHostSave } from "../src/tools/controls.js";
import { executionBlocked } from "../src/tools/inference.js";
import { upscale } from "../src/tools/photos.js";
import { drawerRecovery } from "../src/tools/studio-recovery.js";
import { wasReported } from "../src/telemetry/reported.js";

// The before and after view is its own download. A test can make it fail.
let viewLost = false;
registerHooks({ resolve(specifier, context, next) {
  if (viewLost && specifier.endsWith("/image-compare.js")) throw new Error("Failed to fetch dynamically imported module");
  return next(specifier, context);
} });

const W = 8, H = 6;
// How solid one column of the photo is. 255 leaves nothing see-through.
let solid = 90;
class El extends EventTarget {
  constructor(tag) {
    super();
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
  addEventListener(type, fn) {
    super.addEventListener(type, fn);
    this.listeners[type] ??= fn;
  }
  contains(node) { return this.children.includes(node); }
  getContext() {
    // A photo with a see-through column.
    const filled = (w, h) => Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => i % 4 < 3 ? (i * 7) % 256 : (i >> 2) % w === 3 ? solid : 255);
    return {
      drawImage: source => {
        if (source.pixels) this.pixels = source.pixels.slice();
        this.draws = (this.draws || 0) + 1;
      },
      getImageData: (x, y, width, height) => ({ width, height, data: filled(width, height) }),
      createImageData: (width, height) => {
        this.extraPixels = (this.extraPixels || 0) + width * height;
        return { width, height, data: new Uint8ClampedArray(width * height * 4) };
      },
      putImageData: (image) => { this.pixels = image.data.slice(); this.puts = (this.puts || 0) + 1; },
    };
  }
  toBlob(done, type) { done(new Blob([this.pixels ?? new Uint8Array([1, 2, 3])], { type })); }
}

function inputs(nodes) {
  return nodes.flatMap((n) => (n && typeof n === "object"
    ? [...(n.tagName === "INPUT" ? [n] : []), ...inputs(n.children || [])]
    : []));
}

async function mount(t, { site, result, photo = { size: 500, name: "kite.png" } }) {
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
  let file, type;
  setHostSave(async (blob, name) => {
    steps.push("save");
    file = [name, new Uint8ClampedArray(await blob.arrayBuffer())];
    type = blob.type;
    return true;
  });
  globalThis.Worker = class {
    postMessage() { queueMicrotask(() => this.onmessage({ data: { result } })); }
    terminate() {}
  };
  let now = 0;
  performance.now = () => (now += 10);

  let shown, cleanup;
  const ctx = { tool: { id: "upscale" }, signal: new AbortController().signal, status() {}, measure() {},
    exportReady() { steps.push("ready"); },
    show(...nodes) { shown = nodes; }, run: (work) => work(ctx), cleanup(fn) { cleanup = fn; } };
  await upscale(ctx, photo);
  return { shown, file: () => file, type: () => type, steps, fields: inputs(shown), cleanup };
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
  const [comparison, note, saves] = shown;
  const dimensions = comparison.tools.children.at(-1);
  const photo = comparison.children[0].children[1].children[0];
  const widthField = dimensions.children[0], heightLabel = dimensions.children[1], save = saves.children[0];
  const { data: base } = photo.getContext().getImageData(0, 0, W * 4, H * 4);
  const full = blendExpected(base, 1);

  assert.deepEqual(fields.map((n) => n.type), ["number"], "Export width is the only field: no Detail slider");
  assert.equal(widthField.type, "number");
  assert.equal(Number(widthField.value), W * 4);
  assert.equal(note.hidden, true, "no note repeats the zoom buttons");
  assert.equal(note.textContent, "");
  assert.deepEqual(photo.pixels, full, "opens at the Real-ESRGAN result");
  assert.equal(photo.extraPixels ?? 0, 0, "the website can blend in place");
  assert.equal(photo.puts, 1, "paint the initial enlargement once");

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
  assert.equal(file()[0], "kite-upscaled-16.png", "a smaller size has its width in the name");
  assert.deepEqual(steps, ["ready", "save", "ready", "save"]);
  widthField.listeners.change();

  for (const broken of ["5000", "", "0"]) {
    widthField.value = broken;
    widthField.oninput();
    assert.equal(save.disabled, true, "nothing changes while someone types");
    widthField.listeners.change();
    assert.deepEqual([Number(widthField.value), save.disabled, heightLabel.textContent], [W * 4, false, "× " + (H * 4) + " px"], broken);
  }
});

test("a blocked PNG download keeps the enlargement ready to save again", async t => {
  const { shown, steps } = await mount(t, { site: true, result: rgb });
  const save = shown[2].children[0], blocked = new DOMException("Blocked by the browser", "SecurityError");
  let attempts = 0, bytes;
  setHostSave(async blob => {
    if (!attempts++) throw blocked;
    bytes = new Uint8ClampedArray(await blob.arrayBuffer());
    return true;
  });
  await assert.rejects(save.onclick(), err => {
    assert.equal(executionBlocked(err), false);
    assert.equal(wasReported(err), true);
    assert.equal(drawerRecovery(err, { id: "upscale", source: "step" }).message, "Could not save this photo. Try again.");
    return true;
  });
  assert.equal(save.disabled, false);
  await save.onclick();
  assert.equal(attempts, 2);
  assert.deepEqual(steps, ["ready", "ready"]);
  assert.deepEqual(bytes, shown[0].children[0].children[1].children[0].pixels);
});

test("a website PNG survives a restart, and a late restore cannot redraw a closed preview", async t => {
  const { shown, file, cleanup } = await mount(t, { site: true, result: rgb });
  const photo = shown[0].children[0].children[1].children[0], save = shown[2].children[0];
  const expected = photo.pixels.slice();
  await new Promise(setImmediate);
  photo.listeners.contextlost?.();
  photo.pixels.fill(0);
  await save.onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", expected], "Save still works before the canvas is restored");
  const resume = Promise.withResolvers();
  globalThis.createImageBitmap = async blob => {
    await resume.promise;
    return { width: W * 4, height: H * 4, pixels: new Uint8ClampedArray(await blob.arrayBuffer()) };
  };
  const draws = photo.draws;
  const restoring = photo.listeners.contextrestored();
  cleanup();
  resume.resolve();
  await restoring;
  assert.equal(photo.draws, draws);
  assert.equal(photo.width, 0);
  await assert.rejects(save.onclick(), /no longer available/);
});

test("a failed automatic PNG encode can be retried, but a cleared canvas never replaces it", async t => {
  const encode = El.prototype.toBlob;
  let attempts = 0;
  t.mock.method(El.prototype, "toBlob", function (done) {
    if (!attempts++) return done(null);
    encode.call(this, done, "image/png");
  });
  const { shown, file } = await mount(t, { site: true, result: rgb });
  const photo = shown[0].children[0].children[1].children[0], save = shown[2].children[0];
  await new Promise(setImmediate);
  await save.onclick();
  const expected = photo.pixels.slice();
  assert.deepEqual(file(), ["kite-upscaled.png", expected]);
  photo.listeners.contextlost();
  photo.pixels.fill(0);
  await save.onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", expected]);
  assert.equal(attempts, 2);
});

test("a context lost before PNG capture cannot supply a blank fallback", async () => {
  const { png } = await import("../src/tools/local-vision.js");
  for (const offscreen of [false, true]) {
    let lost = true;
    const canvas = Object.assign(new El("canvas"), {
      width: 1, height: 1, getContext: () => ({ isContextLost: () => lost }),
    });
    if (offscreen) canvas.convertToBlob = async () => new Blob(["blank"]);
    const pending = png(canvas);
    lost = false;
    canvas.dispatchEvent(new Event("contextrestored"));
    await assert.rejects(pending, /Could not save this photo/);
  }
});

for (const captured of [false, true]) test("a PNG retry during a canvas reset " +
  (captured ? "keeps the worker snapshot" : "never saves or caches cleared pixels"), async t => {
  checkReports(t, "upscale");
  t.mock.method(El.prototype, "toBlob", done => done(null), { times: 1 });
  const { shown, file, steps } = await mount(t, { site: true, result: rgb });
  await new Promise(setImmediate); // The automatic snapshot failed.
  const photo = shown[0].frame.children[1].children[0], save = shown[2].children[0];
  const expected = photo.pixels.slice();
  t.mock.method(Worker.prototype, "postMessage", function () {
    photo.pixels.fill(0);
    photo.dispatchEvent(new Event("contextlost"));
    globalThis.createImageBitmap = async blob => ({
      width: photo.width, height: photo.height, pixels: new Uint8ClampedArray(await blob.arrayBuffer()),
    });
    photo.dispatchEvent(new Event("contextrestored"));
    this.onmessage({ data: captured ? new Blob([expected], { type: "image/png" }) : null });
  });
  if (captured) {
    await save.onclick();
    assert.deepEqual(file(), ["kite-upscaled.png", expected]);
    await t.waitFor(() => assert.ok(photo.pixels[3]));
    assert.deepEqual(photo.pixels, expected);
    assert.ok(shown[1].hidden);
  } else {
    await assert.rejects(save.onclick(), /Could not save this photo/);
    await assert.rejects(save.onclick(), /no longer available/);
    assert.equal(file(), undefined);
    assert.deepEqual(steps, []);
  }
});

test("losing the preview after a failed snapshot cannot produce an empty download", async t => {
  t.mock.method(El.prototype, "toBlob", done => done(null));
  const { shown, file, steps } = await mount(t, { site: true, result: rgb });
  const photo = shown[0].children[0].children[1].children[0];
  await new Promise(setImmediate);
  photo.listeners.contextlost();
  photo.pixels.fill(0);
  await assert.rejects(shown[2].children[0].onclick(), /no longer available/);
  assert.equal(file(), undefined);
  assert.deepEqual(steps, []);
});

test("chat restores the chosen view and saves the last Detail setting while the canvas is clear", async t => {
  const { shown, file } = await mount(t, { site: false, result: rgb });
  const [views, viewport, detail, , , saves] = shown;
  const photo = viewport.children[0], [before, after] = views.children;
  detail.children[0].value = "35";
  await detail.children[0].oninput();
  const enhanced = photo.pixels.slice();
  photo.listeners.contextlost?.();
  photo.pixels.fill(0);
  await saves.children[1].onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", enhanced]);
  await photo.listeners.contextrestored();
  assert.deepEqual(photo.pixels, enhanced);
  before.onclick();
  const original = photo.pixels.slice();
  assert.notDeepEqual(original, enhanced);
  photo.listeners.contextlost();
  photo.pixels.fill(0);
  await photo.listeners.contextrestored();
  assert.deepEqual(photo.pixels, original);
  after.onclick();
  assert.deepEqual(photo.pixels, enhanced);
});

test("comparison hands keyboard focus to the divider when zoom disables the pressed button", async t => {
  const { shown: [comparison] } = await mount(t, { site: true, result: rgb });
  const [frame, , toolbar] = comparison.children;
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
  assert.equal(Number(slider.value), 100);
  assert.deepEqual(photo.pixels, expected(1), "opens at full strength, like the website");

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

test("in chat, Save stays on while the original shows and still writes the enhanced photo", async (t) => {
  const { shown, file, fields } = await mount(t, { site: false, result: rgb });
  const [toggle, viewport, , , , saves] = shown;
  const photo = viewport.children[0], save = saves.children[1], [slider, widthField] = fields;
  const enhanced = photo.pixels.slice();
  toggle.children[0].onclick();
  assert.notDeepEqual(photo.pixels, enhanced, "the original is on screen");
  assert.deepEqual([save.disabled, widthField.disabled, slider.disabled], [false, false, true]);
  await save.onclick();
  assert.deepEqual(file(), ["kite-upscaled.png", enhanced]);
  widthField.value = "16";
  widthField.oninput();
  await save.onclick();
  assert.equal(file()[0], "kite-upscaled-16.png");
  toggle.children[1].onclick();
  assert.deepEqual(photo.pixels, enhanced);
  assert.equal(slider.disabled, false);
});

test("a JPG or HEIC saves as a JPG, and anything else or see-through as a PNG", async t => {
  const jpg = [0xff, 0xd8, 0xff], png = [0x89, 0x50, 0x4e, 0x47], heic = [0, 0, 0, 24, ...Buffer.from("ftypheic")];
  t.after(() => { solid = 90; });
  for (const site of [true, false]) for (const [bytes, clear, ending] of [
    [jpg, 255, "jpg"], [heic, 255, "jpg"], [png, 255, "png"], [jpg, 90, "png"], [heic, 90, "png"],
  ]) {
    solid = clear;
    const photo = { size: 500, name: "kite.photo", slice: () => new Blob([Uint8Array.from(bytes)]) };
    const { shown, file, type, fields } = await mount(t, { site, result: rgb, photo });
    const save = shown.at(-1).children.at(-1), widthField = fields.at(-1);
    assert.equal(save.textContent, "Save " + ending.toUpperCase());
    await save.onclick();
    assert.deepEqual([file()[0], type()], ["kite-upscaled." + ending, ending === "jpg" ? "image/jpeg" : "image/png"]);
    widthField.value = "16";
    widthField.oninput();
    await save.onclick();
    assert.equal(file()[0], "kite-upscaled-16." + ending);
  }
});

test("the website opens a sharp photo zoomed in once the picture is on the page, and a small or low one whole", async t => {
  const was = globalThis.ResizeObserver, seen = [];
  t.after(() => { if (was) globalThis.ResizeObserver = was; else delete globalThis.ResizeObserver; });
  globalThis.ResizeObserver = class {
    constructor(run) { this.run = run; }
    observe(node) { seen.push({ node, run: this.run, watcher: this }); }
    disconnect() { this.gone = true; }
  };
  for (const [room, tall, level] of [[4, 200, "4×"], [7, 200, "2×"], [W, 200, "1×"], [4, 119, "1×"]]) {
    seen.length = 0;
    const { shown: [comparison] } = await mount(t, { site: true, result: rgb });
    const zoom = comparison.tools.children[1], { node, run, watcher } = seen.at(-1);
    assert.equal(node, comparison.frame);
    // The studio is still showing progress, so the picture has no size yet.
    Object.assign(node, { offsetWidth: 0, offsetHeight: 0 });
    run();
    assert.equal(zoom.textContent, "1×");
    Object.assign(node, { offsetWidth: room, offsetHeight: tall });
    run();
    assert.equal(zoom.textContent, level, `${room} px of room, ${tall} px tall`);
    assert.ok(watcher.gone, "later resizes leave the person's zoom alone");
  }
});

test("without the before and after view, the finished photo still shows and saves", async t => {
  const was = globalThis.ResizeObserver;
  t.after(() => { viewLost = false; if (was) globalThis.ResizeObserver = was; else delete globalThis.ResizeObserver; });
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  viewLost = true;
  const { shown, file, fields } = await mount(t, { site: true, result: rgb });
  const [viewport, dimensions] = shown, photo = viewport.children[0];
  const { data: base } = photo.getContext().getImageData(0, 0, W * 4, H * 4);
  assert.deepEqual(photo.pixels, blendExpected(base, 1), "the whole enhanced picture");
  assert.deepEqual(fields, [dimensions.children[0]]);
  await shown.at(-1).children[0].onclick();
  assert.equal(file()[0], "kite-upscaled.png");
});

test("releasing a photo during PNG capture cancels the fallback encode", async () => {
  const { png, release } = await import("../src/tools/local-vision.js");
  let attempts = 0;
  const canvas = {
    width: 2, height: 2,
    toBlob(done) { attempts++; done(null); },
  };
  const pending = png(canvas);
  release(canvas);
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(attempts, 0);
});
