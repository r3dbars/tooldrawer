import test from "node:test";
import assert from "node:assert/strict";
import { isAlphaSilhouette } from "../src/tools/cutout-interior.js";
import { cutout, raster } from "../src/tools/local-vision.js";
import { heifHeader } from "./heif-build.mjs";
import { setHostSave } from "../src/tools/controls.js";
import { checkReports } from "./reports.mjs";

function setupCutoutEnv(t, resultBlob) {
  const prevDoc = globalThis.document;
  const prevBitmap = globalThis.createImageBitmap;
  const prevWorker = globalThis.Worker;
  const prevCreateUrl = URL.createObjectURL;
  const prevRevokeUrl = URL.revokeObjectURL;

  class MockEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = { setProperty() {} };
      this.classList = { add() {}, remove() {}, toggle() {} };
      this.className = "";
      this.textContent = "";
      this.value = "";
      this.disabled = false;
      this.hidden = false;
      this.width = 0;
      this.height = 0;
      this.naturalWidth = 32;
      this.naturalHeight = 32;
    }
    append(...nodes) { this.children.push(...nodes); }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    addEventListener() {}
    removeEventListener() {}
    dispatchEvent() {}
    decode() { return Promise.resolve(); }
    getContext() {
      return {
        drawImage() {},
        fillRect() {},
      };
    }
    toBlob(cb) {
      cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" }));
    }
  }

  globalThis.document = {
    createElement: (tag) => new MockEl(tag),
    querySelector: () => null,
    body: { append() {} },
  };
  globalThis.createImageBitmap = async () => ({ width: 32, height: 32, close() {} });
  URL.createObjectURL = () => "blob:mock-cutout";
  URL.revokeObjectURL = () => {};
  globalThis.Worker = class {
    postMessage() {
      queueMicrotask(() => this.onmessage({ data: { result: resultBlob } }));
    }
    terminate() {}
  };

  t.after(() => {
    globalThis.document = prevDoc;
    globalThis.createImageBitmap = prevBitmap;
    globalThis.Worker = prevWorker;
    URL.createObjectURL = prevCreateUrl;
    URL.revokeObjectURL = prevRevokeUrl;
  });
}

test("a silhouette needs clear space, a solid shape and just one visible color across all rows", () => {
  const clear = Uint8Array.of(240, 80, 25, 0);
  const ink = Uint8Array.of(0, 0, 0, 255);
  const edge = Uint8Array.of(0, 0, 0, 80);
  assert.ok(isAlphaSilhouette([clear, edge, ink]));
  assert.ok(isAlphaSilhouette([Uint8Array.of(10, 20, 30, 255, 10, 20, 30, 100), clear]));
  assert.ok(!isAlphaSilhouette([clear, edge]), "faint pixels alone");
  assert.ok(!isAlphaSilhouette([edge, ink]), "no clear background");
  assert.ok(!isAlphaSilhouette([clear, ink, Uint8Array.of(0, 0, 1, 40)]), "a second visible color");
});

test("cutout throws a clear error when infer returns an empty blob", async (t) => {
  setupCutoutEnv(t, new Blob([], { type: "image/png" }));
  const measures = [];
  const ctx = {
    tool: { id: "cutout" },
    activation: 1,
    signal: new AbortController().signal,
    status() {},
    url: () => "blob:mock",
    measure(...args) { measures.push(args); },
    cleanup() {},
    show() { throw new Error("should not show broken preview"); },
  };
  await assert.rejects(cutout(ctx, { size: 100 }), /Could not create the cutout image/);
  assert.deepEqual(measures, [["cutout_images", 1, 1]]);
});

test("cutout keeps the original dimensions when a rotated photo is reduced during decoding", async (t) => {
  setupCutoutEnv(t, new Blob(["cutout"], { type: "image/png" }));
  const photo = new File([heifHeader({ width: 4200, height: 1050, rotation: 90 })], "tall.heic", { type: "image/heic" });
  let shown, requested;
  globalThis.createImageBitmap = async (file, options) => {
    if (file === photo) requested = [options.resizeWidth, options.resizeHeight];
    return { width: 1024, height: 4096, close() {} };
  };
  await cutout({
    tool: { id: "cutout" }, signal: new AbortController().signal,
    status() {}, cleanup() {}, show(...nodes) { shown = nodes; },
  }, photo);
  assert.deepEqual(requested, [1024, 4096]);
  assert.equal(shown[1].textContent, "Saved at 1,024 × 4,096. Your photo is 1,050 × 4,200.");
});

test("leaving during transparent PNG preparation abandons the save but keeps the cutout for a retry", async t => {
  checkReports(t, "cutout");
  const png = new Blob(["cutout"], { type: "image/png" });
  setupCutoutEnv(t, png);
  const saves = [];
  setHostSave(async blob => { saves.push(blob); return true; });
  t.after(() => setHostSave(undefined));
  let button, interrupt;
  const ctx = {
    tool: { id: "cutout" }, activation: 1, signal: new AbortController().signal,
    status() {}, cleanup() {}, onInterrupt(fn) { interrupt = fn; },
    show(...nodes) { button = nodes[2].children[0]; },
  };
  await cutout(ctx, { name: "leaf.png", size: 100 });
  const pending = button.onclick();
  ctx.activation++;
  interrupt?.();
  assert.equal(button.disabled, false, "retry is available while the first encode is still pending");
  const retry = button.onclick();
  await pending;
  await retry;
  assert.equal(button.disabled, false);
  assert.deepEqual(saves, [png]);
});

test("cutout adds a subtle border on the White stage and guards transparent PNG saves", async (t) => {
  setupCutoutEnv(t, new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" }));
  let shown, cleanupFn, interrupt;
  const ctx = {
    tool: { id: "cutout" },
    activation: 1,
    signal: new AbortController().signal,
    status() {},
    url: () => "blob:mock",
    measure() {},
    cleanup(fn) { cleanupFn = fn; },
    onInterrupt(fn) { interrupt = fn; },
    show(...nodes) { shown = nodes; },
    openLocal() {},
  };
  await cutout(ctx, { size: 100 });

  const stage = shown[0].frame;
  const backgrounds = shown[1];
  const [transparentSwatch, whiteSwatch, darkSwatch] = backgrounds.children.slice(1);
  const saves = shown[2];
  const transparentSave = saves.children[0];
  const feedback = shown.at(-1);

  // Transparent starts with a transparent 1px border (no layout jump).
  assert.equal(stage.style.border, "1px solid transparent");
  // White applies a subtle 1px border so the white stage stays visible on the white card.
  whiteSwatch.onclick();
  assert.equal(stage.style.background, "#fff");
  assert.equal(stage.style.border, "1px solid var(--line, #e2ddd5)");
  // Dark restores the transparent border.
  darkSwatch.onclick();
  assert.equal(stage.style.background, "#222");
  assert.equal(stage.style.border, "1px solid transparent");
  transparentSwatch.onclick();

  // The pending PNG belongs to this activation. Leaving the panel must not
  // start a download, even if the person comes back to the same result.
  let downloads = 0;
  URL.createObjectURL = () => { downloads++; return "blob:mock-cutout"; };
  const pending = transparentSave.onclick();
  ctx.activation++;
  interrupt();
  await pending;
  assert.equal(downloads, 0);
  assert.equal(transparentSave.disabled, false);
  assert.equal(feedback.textContent, "");

  // Save transparent PNG catches errors cleanly instead of rejecting unhandled and restores controls.
  URL.createObjectURL = () => { throw new Error("sandbox save blocked"); };
  document.hasFocus = () => true;
  transparentSave.focus = () => { if (!transparentSave.disabled) document.activeElement = transparentSave; };
  transparentSave.focus();
  const blocked = transparentSave.onclick();
  assert.equal(transparentSave.disabled, true);
  document.activeElement = document.body;
  await blocked;
  assert.equal(feedback.textContent, "Could not save this PNG. Try again.");
  assert.equal(transparentSave.disabled, false);
  assert.equal(document.activeElement, transparentSave);

  // After disposal, Save transparent PNG is a safe no-op.
  feedback.textContent = "";
  cleanupFn();
  await transparentSave.onclick();
  assert.equal(feedback.textContent, "");
});

test("raster fits narrow JPEGs using the decoded EXIF orientation and nearest nonzero size", async t => {
  setupCutoutEnv(t);
  for (const [orientation, long, short, expected] of [
    [1, 8000, 2, [4096, 1]],
    [6, 8000, 2, [1, 4096]],
    [8, 9000, 1, [1, 4096]],
  ]) {
    // Synthetic APP1 and SOF headers. The bitmap stand-in supplies the rotated pixels.
    const header = Uint8Array.of(
      0xff, 0xd8, 0xff, 0xe1, 0, 34, 69, 120, 105, 102, 0, 0,
      73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0,
      orientation, 0, 0, 0, 0, 0, 0, 0,
      0xff, 0xc0, 0, 11, 8, 0, short, long >> 8, long & 255, 1, 1, 0x11, 0, 0xff, 0xd9,
    );
    const decoded = orientation === 1 ? [long, short] : [short, long];
    let requested;
    globalThis.createImageBitmap = async (_, options) => {
      requested = options.imageOrientation;
      return { width: decoded[0], height: decoded[1], close() {} };
    };
    const sizes = [];
    const canvas = await raster(new Blob([header], { type: "image/jpeg" }),
      (w, h) => sizes.push([w, h]), { maxSide: 4096 });
    assert.equal(requested, "from-image");
    assert.deepEqual(sizes, [[long, short], decoded]);
    assert.deepEqual([canvas.width, canvas.height], expected);
  }
});
