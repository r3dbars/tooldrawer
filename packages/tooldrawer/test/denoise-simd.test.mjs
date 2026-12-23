// clean-audio swaps the denoiser's slowest function for a SIMD one. Run on the
// installed package: the same samples come out, whatever goes in, and any
// module or runtime it was not made for gets the package's own code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Rnnoise } from "@shiguredo/rnnoise-wasm";
import { functionBody, loadDenoiser } from "../src/shared/denoise-simd.js";

const RATE = 48000, FRAME = 480;
globalThis.WorkerGlobalScope ??= class {};

// Load the package while noting each module it really starts.
async function load(t, start) {
  const native = WebAssembly.instantiate, built = [];
  const spy = t.mock.method(WebAssembly, "instantiate", (bytes, ...rest) => {
    built.push(bytes);
    return native.call(WebAssembly, bytes, ...rest);
  });
  const model = await start();
  spy.mock.restore();
  return { model, built };
}

let seed = 11;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const signal = (seconds, at) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => at(i / RATE, i));
const buzz = (t) => (((t * (130 + 20 * Math.sin(t * 4))) % 1) - 0.5) * 12000 * Math.max(0, Math.sin(t * 9));
// In the package's own units, where full scale is 32768.
const RECORDINGS = {
  "a voice-like buzz in hiss": signal(2, (t) => buzz(t) + (random() - 0.5) * 2500),
  silence: signal(1, () => 0),
  "clipping, then far past full scale": signal(1, (t, i) => (i % 200 < 100 ? 32767 : -32768) * (t < 0.5 ? 1 : 1e6)),
  denormals: signal(1, () => (random() - 0.5) * 1e-39),
  "one frame": signal(0.01, buzz),
  "a click": signal(0.5, (t, i) => (i === 7000 ? 32767 : 0)),
  "a bad sample in the middle": signal(1, (t, i) => (i === 24000 ? NaN : buzz(t))),
  "an infinite sample in the middle": signal(1, (t, i) => (i === 24000 ? Infinity : buzz(t))),
};

function clean(model, pcm) {
  const state = model.createDenoiseState(), frame = new Float32Array(FRAME);
  const out = new Float32Array(pcm.length), voice = [];
  for (let i = 0; i < pcm.length; i += FRAME) {
    frame.set(pcm.subarray(i, i + FRAME));
    voice.push(state.processFrame(frame));
    out.set(frame, i);
  }
  state.destroy();
  // Which NaN it is means nothing: clean-audio turns every one into 0.
  return { bits: new Uint32Array(out.map((v) => (Number.isNaN(v) ? NaN : v)).buffer), voice };
}

test("the installed denoiser gives the same samples with the SIMD layer", async (t) => {
  const plain = await load(t, () => Rnnoise.load()), fast = await load(t, () => loadDenoiser(Rnnoise));
  assert.equal(plain.built.length, 1);
  assert.equal(fast.built.length, 1);
  // assert.ok, because printing a difference between two modules takes minutes.
  assert.ok(fast.built[0].length !== plain.built[0].length, "the SIMD layer is in use");
  for (const [name, pcm] of Object.entries(RECORDINGS)) {
    const a = clean(plain.model, pcm), b = clean(fast.model, pcm);
    assert.deepEqual(b.voice, a.voice, name);
    assert.equal(Buffer.compare(Buffer.from(b.bits.buffer), Buffer.from(a.bits.buffer)), 0, name);
  }
});

test("a module that differs by one byte is left alone", async (t) => {
  const { built: [pinned] } = await load(t, () => Rnnoise.load());
  const layer = functionBody(pinned, 48);
  // A byte in the layer itself, then one of the weights.
  for (const at of [layer.end - 20, pinned.length - 500_000]) {
    const other = pinned.slice();
    other[at] ^= 1;
    const spy = t.mock.method(WebAssembly, "instantiate", async (bytes) => bytes);
    assert.ok(await loadDenoiser({ load: () => WebAssembly.instantiate(other) }) === other);
    assert.ok(await loadDenoiser({ load: () => WebAssembly.instantiate(pinned) }) !== pinned);
    spy.mock.restore();
  }
});

// In a process of its own, because a stray rejection ends a Node process.
test("clean-audio still works where the SIMD module cannot run", async () => {
  const script = `
    const native = WebAssembly.instantiate, started = [];
    if (process.argv[1] === "validate") WebAssembly.validate = () => false;
    WebAssembly.instantiate = async (bytes, ...rest) => {
      if (process.argv[1] === "instantiate" && started.push(0) === 1) throw new WebAssembly.CompileError("no SIMD");
      return native.call(WebAssembly, bytes, ...rest);
    };
    const { denoiseSamples48k } = await import(${JSON.stringify(new URL("../src/tools/clean-audio.mjs", import.meta.url).href)});
    const { createHash } = await import("node:crypto");
    const pcm = Float32Array.from({ length: 48000 }, (_, i) => Math.sin(i * i / 9e5) * 0.4);
    const out = await denoiseSamples48k(pcm);
    await new Promise((r) => setTimeout(r, 20));
    console.log(createHash("sha256").update(new Uint8Array(out.buffer)).digest("hex"), typeof globalThis.WorkerGlobalScope);`;
  const run = async (mode) =>
    promisify(execFile)(process.execPath, ["--input-type=module", "-e", script, mode]);
  const normal = await run("normal");
  assert.match(normal.stdout, /^[0-9a-f]{64} undefined\n$/);
  for (const mode of ["validate", "instantiate"]) {
    assert.deepEqual(await run(mode), { stdout: normal.stdout, stderr: "" }, mode);
  }
});
