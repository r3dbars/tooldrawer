// Background Remover prepares its model on open from saved files only. A photo chosen while
// that preparation is failing must start a normal download, never inherit "saved files only".
import assert from "node:assert/strict";
import test from "node:test";
import { inference } from "../src/tools/inference.js";

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };

// The worker's own program with a stand-in library. `repair` stays open until the test ends it,
// as a slow look through Cache Storage does.
function worker() {
  const posts = [];
  let finish, repairs = 0;
  const self = { fetch: async () => {}, navigator: {}, tdDelivery: {}, postMessage: m => posts.push(m) };
  class RawImage {
    static async read() { return new RawImage(); }
    static fromTensor() { return { resize() {} }; }
    channels = 3; width = 1; height = 1; data = null;
    clone() { return this; }
    putAlpha() { return this; }
    async toBlob() { return "picture"; }
  }
  const pipe = Object.assign(() => {}, {
    model: Object.assign(async () => ({ out: [{ data: [], mul_: () => ({ to: () => ({ dims: [1, 1], data: [0] }) }) }] }),
      { sessions: { model: { inputNames: ["pixel_values"], outputNames: ["out"] } } }),
    processor: async () => ({ pixel_values: {} }),
  });
  const lib = { RawImage, env: { backends: { onnx: { wasm: { wasmPaths: {} } } } }, async pipeline() {
    if (self.onlyCachedModels) throw Object.assign(new Error("Skipped uncached model download"), { code: "cancelled" });
    return pipe;
  } };
  const source = inference.toString().replaceAll("await import(host + library)", "await library_()");
  new Function("self", "Cache", "library_", `(${source})("model", 1, () => self.repair(), () => {}, null)`)(
    Object.assign(self, { repair: () => ++repairs === 1 ? new Promise(done => { finish = done; }) : false }), undefined, async () => lib);
  return { posts, send: data => self.onmessage({ data }), repairing: () => !!finish, endRepair: () => finish(false) };
}

test("a photo chosen while the saved-only preparation is failing still gets its cutout", async () => {
  const w = worker();
  w.send({ prepare: true });
  await settle();
  assert.ok(w.repairing(), "the preparation is checking its saved copy");
  w.send({ input: "photo" });
  await settle();
  w.endRepair();
  await settle();
  assert.deepEqual(w.posts.filter(p => p.error), []);
  assert.ok(w.posts.some(p => p.result === "picture"));
});

test("a preparation that finds nothing saved says nothing, and the next photo downloads", async () => {
  const w = worker();
  w.send({ prepare: true });
  await settle();
  w.endRepair();
  await settle();
  assert.deepEqual(w.posts, []);
  w.send({ input: "photo" });
  await settle();
  assert.ok(w.posts.some(p => p.result === "picture"));
});
