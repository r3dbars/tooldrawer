import test from "node:test";
import assert from "node:assert/strict";
import { cutout } from "../src/tools/local-vision.js";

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
      this.style = {};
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

test("cutout adds a subtle border on the White stage and guards transparent PNG saves", async (t) => {
  setupCutoutEnv(t, new Blob([new Uint8Array([9, 8, 7])], { type: "image/png" }));
  let shown, cleanupFn;
  const ctx = {
    tool: { id: "cutout" },
    activation: 1,
    signal: new AbortController().signal,
    status() {},
    url: () => "blob:mock",
    measure() {},
    cleanup(fn) { cleanupFn = fn; },
    show(...nodes) { shown = nodes; },
    openLocal() {},
  };
  await cutout(ctx, { size: 100 });

  const stage = shown[0];
  const backgrounds = shown[2];
  const [transparentSwatch, whiteSwatch, darkSwatch] = backgrounds.children.slice(1);
  const saves = shown[3];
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

  // Save transparent PNG catches errors cleanly instead of rejecting unhandled and restores controls.
  URL.createObjectURL = () => { throw new Error("sandbox save blocked"); };
  await transparentSave.onclick();
  assert.equal(feedback.textContent, "Could not save this PNG. Try again.");
  assert.equal(transparentSave.disabled, false);

  // After disposal, Save transparent PNG is a safe no-op.
  feedback.textContent = "";
  cleanupFn();
  await transparentSave.onclick();
  assert.equal(feedback.textContent, "");
});
