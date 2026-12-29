import test from "node:test";
import assert from "node:assert/strict";
import { encodePng, parsePng } from "../scripts/fixtures/encoders.mjs";
import { setHostSave } from "../src/tools/controls.js";
import { DRAWERS } from "../src/tools/drawers.js";
import { mountDrawer } from "../src/tools/studio.js";
import { createVoiceHarness } from "./voice-harness.mjs";

const png = (w, h, pixels) => new Blob([encodePng(w, h, pixels)], { type: "image/png" });
const decode = async file => parsePng(Buffer.from(await file.bytes()));
const button = (root, name) => root.querySelectorAll("button").find(b => b.textContent === name);

// Tiny nearest-neighbor canvas. The panel still does the real Detail blend,
// alpha handling, export sizing and choice of image to hand off.
function canvas(node) {
  const context = {
    drawImage(image, x, y, w, h) {
      node.pixels = new Uint8ClampedArray(w * h * 4);
      for (let row = 0; row < h; row++) for (let col = 0; col < w; col++) {
        const i = 4 * (Math.floor(row * image.height / h) * image.width + Math.floor(col * image.width / w));
        node.pixels.set(image.pixels.subarray(i, i + 4), 4 * (row * w + col));
      }
    },
    getImageData: () => ({ data: node.pixels.slice() }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
    putImageData(image) { node.pixels = image.data.slice(); },
  };
  node.getContext = () => context;
  node.convertToBlob = async () => png(node.width, node.height, node.pixels);
}

test("a cutout round trip preserves transparency, export size and the previous result until replacement succeeds", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  createVoiceHarness(t, { search: "?td_probe=audit" });
  globalThis.__SITE_BUILD__ = globalThis.__FLUX_DEV__ = true;
  globalThis.createImageBitmap = decode;
  t.after(() => {
    delete globalThis.__SITE_BUILD__;
    delete globalThis.__FLUX_DEV__;
    delete globalThis.createImageBitmap;
  });
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    node.style.removeProperty = node.style.setProperty = () => {};
    if (tag === "canvas") canvas(node);
    if (tag === "input") Object.defineProperties(node, {
      valueAsNumber: { get: () => Number(node.value) },
      validity: { get: () => ({ valid: node.value > 0 && node.value <= node.max }) },
    });
    if (tag === "dialog") {
      node.showModal = () => { node.open = true; };
      node.close = value => { node.open = false; node.returnValue = value; node.dispatchEvent(new Event("close")); };
    }
    return node;
  };
  const mask = Buffer.alloc(8 * 4 * 4, Buffer.from([12, 34, 56, 255]));
  mask[3] = 0;
  const transparent = png(8, 4, mask);
  let cutoutResult = transparent;
  globalThis.Worker = class extends EventTarget {
    terminate() {}
    postMessage({ type, input }) {
      const result = type === "upscale" ? new Uint8Array(input.width * input.height * 48).fill(80) : cutoutResult;
      queueMicrotask(() => this.onmessage({ data: { result } }));
    }
  };
  const views = {}, tools = {}, transfers = [], saved = [];
  setHostSave(async (blob, name) => { saved.push({ blob, name }); return true; });
  let active;
  function openLocal(id, file) {
    tools[active]?.onDeactivate();
    active = id;
    tools[id].onActivate();
    if (!file) return;
    transfers.push({ id, file });
    tools[id].acceptFiles([file], { via: "other" });
  }
  for (const id of ["cutout", "upscale"]) {
    views[id] = create("main");
    tools[id] = mountDrawer(DRAWERS.find(d => d.id === id), {
      container: views[id], openLocal, isStandalone: () => true, onStatus() {},
    });
    t.after(() => { tools[id].onDeactivate(); tools[id].dispose(); });
  }
  const ready = () => t.waitFor(() => assert.equal(tools[active].modelBusy, false));
  const { cutout, upscale } = views;
  openLocal("cutout");
  tools.cutout.acceptFiles([new File([png(8, 4, Buffer.alloc(128, 255))], "kite.png", { type: "image/png" })]);
  await ready();
  button(cutout, "White").click();
  await button(cutout, "Upscale transparent PNG").onclick();
  await ready();
  assert.equal(active, "upscale");
  assert.deepEqual(await transfers[0].file.bytes(), await transparent.bytes());
  const width = upscale.querySelectorAll("input").find(i => i.type === "number");
  const remove = button(upscale, "Remove background");
  assert.equal(width.valueAsNumber, 32);
  width.value = 0;
  width.oninput();
  assert.ok(remove.disabled);
  await remove.onclick();
  assert.equal(transfers.length, 1);
  width.value = 16;
  width.oninput();
  await button(upscale, "Save PNG").onclick();
  const output = await decode(saved[0].blob);
  assert.deepEqual([output.width, output.height], [16, 8]);
  assert.deepEqual([output.pixels[3], output.pixels[8], output.pixels[11]], [0, 80, 255]);

  const cancelled = remove.onclick();
  openLocal("cutout");
  await cancelled;
  assert.equal(transfers.length, 1);
  openLocal("upscale");
  await remove.onclick();
  assert.equal(active, "cutout");
  assert.equal(transfers[1].file.name, "kite-cutout-upscaled-16.png");
  assert.deepEqual(await transfers[1].file.bytes(), await saved[0].blob.bytes());
  const dialog = () => document.body.querySelector("dialog");
  button(dialog(), "Keep this one").click();
  assert.equal(dialog(), null);
  assert.equal(button(cutout, "White").getAttribute("aria-pressed"), "true");
  openLocal("upscale");
  await remove.onclick();
  cutoutResult = null;
  button(dialog(), "Replace result").click();
  await ready();
  assert.match(cutout.textContent, /Your previous result is still here/);
  button(cutout, "Transparent").click();
  await button(cutout, "Save transparent PNG").onclick();
  assert.deepEqual(await saved.at(-1).blob.bytes(), await transparent.bytes());
  assert.equal(saved.at(-1).name, "kite-cutout.png");
  cutoutResult = saved[0].blob;
  openLocal("upscale");
  await remove.onclick();
  button(dialog(), "Replace result").click();
  await ready();
  await button(cutout, "Save transparent PNG").onclick();
  assert.equal(saved.at(-1).name, "kite-cutout-upscaled-16-cutout.png");
  assert.deepEqual(await saved.at(-1).blob.bytes(), await cutoutResult.bytes());
  openLocal("upscale");
  assert.equal(width.valueAsNumber, 16);
  await button(upscale, "Save PNG").onclick();
  assert.deepEqual(await saved.at(-1).blob.bytes(), await saved[0].blob.bytes());

  // A normal build still exposes only the existing controls.
  globalThis.__FLUX_DEV__ = false;
  tools.upscale.acceptFiles([transfers[0].file], { via: "other" });
  await ready();
  assert.equal(dialog(), null);
  assert.equal(button(upscale, "Remove background"), undefined);
  assert.ok(button(upscale, "Save PNG"));

  // The next photo starts with the background picked last.
  const pressed = () => cutout.querySelectorAll("button").filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.textContent);
  openLocal("cutout");
  for (const color of ["Dark", "Transparent"]) {
    button(cutout, color).click();
    tools.cutout.acceptFiles([new File([png(8, 4, Buffer.alloc(128, 255))], "sail.png", { type: "image/png" })], { via: "drop" });
    await ready();
    assert.deepEqual(pressed(), [color]);
    // The one save key on screen names that background, and the handoff stays transparent.
    const keys = cutout.querySelectorAll("button").filter(b => b.textContent.startsWith("Save") && !b.hidden).map(b => b.textContent);
    assert.deepEqual(keys, [color === "Dark" ? "Save with dark background" : "Save transparent PNG"]);
    await button(cutout, "Upscale transparent PNG").onclick();
    await ready();
    assert.deepEqual(await transfers.at(-1).file.bytes(), await cutoutResult.bytes());
    openLocal("cutout");
  }
});
