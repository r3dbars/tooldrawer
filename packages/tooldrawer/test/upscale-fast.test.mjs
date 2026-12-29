// The upscaler's choice between the GPU, Core ML and the plain CPU path. A tiny drawn "model" stands in for
// the real one, so this needs no download, no network and no GPU.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { drift, fastRoutes, openFast } from "../src/core/upscale-fast.mjs";
import { enlargeDetail } from "../src/tools/upscale.mjs";

// Repeats each pixel 4 × 4, as a perfect model would on a flat picture.
function session({ spoil } = {}) {
  let runs = 0;
  const state = { released: 0 };
  return Object.assign(state, {
    inputNames: ["input"], outputNames: ["output"],
    release: async () => { state.released++; },
    async run({ input: { data, dims: [, , high, wide] } }) {
      const area = wide * high, out = new Float32Array(48 * area);
      for (let c = 0; c < 3; c++) for (let y = 0; y < 4 * high; y++) for (let x = 0; x < 4 * wide; x++)
        out[16 * area * c + y * 4 * wide + x] = data[area * c + (y >> 2) * wide + (x >> 2)];
      return { output: { data: await (spoil?.(out, ++runs) ?? out) } };
    },
  });
}
const levels = async () => {
  const { checkLevels } = await import("../src/core/upscale-fast.mjs");
  return checkLevels(session());
};
const open = async (made, options) => openFast("webgpu", new Uint8Array(), { create: async () => made, check: await levels(), ...options });
const photo = () => ({ width: 8, height: 6, rgb: new Uint8Array(8 * 6 * 4).fill(180) });

describe("upscale's faster routes on a Mac", () => {
  it("picks the routes this computer has, fastest first", () => {
    const backends = ["cpu", "webgpu", "coreml"].map(name => ({ name })), mac = { platform: "darwin", arch: "arm64", model: "Apple M1", backends };
    assert.deepEqual(fastRoutes(mac), ["webgpu", "coreml"]);
    assert.deepEqual(fastRoutes({ ...mac, model: "Apple M1 (Virtual)" }), ["coreml"], "a virtual Mac has no GPU of its own");
    assert.deepEqual(fastRoutes({ ...mac, backends: [{ name: "cpu" }] }), []);
    for (const other of [{ arch: "x64" }, { platform: "linux" }, { platform: "win32", arch: "x64" }]) assert.deepEqual(fastRoutes({ ...mac, ...other }), []);
  });

  it("enlarges with a GPU that passes the check, and lets it go", async () => {
    const made = session();
    const rgb = await enlargeDetail(photo(), new Uint8Array(), { routes: ["webgpu"], openRoute: () => open(made) });
    assert.equal(rgb.length, 8 * 6 * 48);
    assert.ok(rgb.every(level => level === 180));
    assert.equal(made.released, 1);
  });

  it("refuses a GPU that answers the drawn pattern wrongly", async () => {
    const made = session({ spoil: out => out.fill(0) });
    await assert.rejects(open(made), /wrong result/);
    assert.equal(made.released, 1);
  });

  it("refuses a black tile after a good check", async () => {
    const gpu = await open(session({ spoil: (out, run) => (run > 1 ? out.fill(0) : out) }));
    const input = { data: new Float32Array(3 * 48).fill(0.7), dims: [1, 3, 6, 8] };
    await assert.rejects(gpu.run({ input }), /wrong result/);
  });

  it("refuses an answer that is not a number", async () => {
    const gpu = await open(session({ spoil: (out, run) => (run > 1 ? out.fill(NaN) : out) }));
    await assert.rejects(gpu.run({ input: { data: new Float32Array(3 * 48), dims: [1, 3, 6, 8] } }), /wrong result/);
  });

  it("gives up on a GPU that never answers or never lets go", async () => {
    const made = session({ spoil: (out, run) => (run > 1 ? new Promise(() => {}) : out) });
    const gpu = await open(made, { patience: 40 });
    made.release = () => new Promise(() => {});
    await assert.rejects(gpu.run({ input: { data: new Float32Array(3 * 48), dims: [1, 3, 6, 8] } }), /did not answer/);
    await gpu.release();
  });

  it("goes to the CPU after a GPU failure, but not after a cancel", async () => {
    // These bytes are no model, so reaching the CPU shows as its load error.
    const failed = async () => { throw Error("GPU trouble"); };
    await assert.rejects(enlargeDetail(photo(), new Uint8Array(4), { routes: ["webgpu", "coreml"], openRoute: failed }),
      error => !/GPU trouble/.test(error.message) && error.name !== "AbortError");
    const stop = new AbortController();
    const cancelled = async () => { stop.abort(); throw Error("GPU trouble"); };
    await assert.rejects(enlargeDetail(photo(), new Uint8Array(4), { routes: ["webgpu", "coreml"], openRoute: cancelled, signal: stop.signal }),
      { name: "AbortError" });
  });

  it("tries Core ML after the GPU fails, in small tiles", async () => {
    const tried = [], sizes = [], made = session();
    const { run } = made;
    made.run = feeds => { sizes.push(feeds.input.dims.slice(2)); return run(feeds); };
    const big = { width: 512, height: 40, rgb: new Uint8Array(512 * 40 * 4).fill(180) };
    const rgb = await enlargeDetail(big, new Uint8Array(), { routes: ["webgpu", "coreml"], openRoute: async route => {
      tried.push(route);
      if (route === "webgpu") throw Error("GPU trouble");
      return made;
    } });
    assert.deepEqual(tried, ["webgpu", "coreml"]);
    assert.deepEqual(sizes, [[40, 290], [40, 290]]);
    assert.ok(rgb.every(level => level === 180));
    assert.equal(made.released, 1);
  });

  it("measures how far an enlarged picture is from the original", () => {
    const input = new Float32Array(3 * 100).fill(0.5);
    assert.ok(drift(input, new Float32Array(48 * 100).fill(0.5), 10, 10) < 1e-6);
    assert.ok(drift(input, new Float32Array(48 * 100), 10, 10) > 0.49);
    assert.equal(drift(new Float32Array(3 * 100).fill(0.01), new Float32Array(48 * 100), 10, 10), Infinity);
    assert.equal(drift(new Float32Array(3 * 100), new Float32Array(48 * 100), 10, 10), 0);
  });
});
