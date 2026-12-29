// Equivalence checks for the faster Clean audio loop in sound.js. The test
// compares the shipped tool with a copy of the original loop, and the
// benchmark prints timings without asserting on them.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { encodeWav } from "../src/tools/encode-wav.js";

// sound.js loads RNNoise through the model mirror. Replace it with a deterministic stand-in,
// imported directly rather than through the pinned hash check.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise" };
    if (specifier === "./verified-import.js") return { shortCircuit: true, url: "mock:verified-import" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:verified-import")
      return { shortCircuit: true, format: "module", source: "export function forgetImport() {} export const deliveredImport = (model) => import(\"https://cdn.jsdelivr.net/npm/\" + model.npm + \"/\" + Object.keys(model.files)[0]);" };
    if (url === "mock:rnnoise")
      return {
        shortCircuit: true,
        format: "module",
        source: "export const Rnnoise = { load: async () => globalThis.__testNoiseModel };",
      };
    return nextLoad(url, context);
  },
});

// A small DOM: enough for Clean audio to build its controls.
class Node {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.style = { setProperty() {} };
    this.dataset = {};
    this.classList = { add() {}, remove() {} };
    this.textContent = "";
    this.value = "";
    this.paused = true;
    this.currentTime = 0;
    this.duration = NaN;
    this.readyState = 0;
  }
  get firstChild() { return this.children[0] ?? null; }
  get lastChild() { return this.children.at(-1) ?? null; }
  get firstElementChild() { return this.firstChild; }
  get childElementCount() { return this.children.length; }
  get namespaceURI() { return "http://www.w3.org/2000/svg"; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener() {}
  removeEventListener() {}
  add(option) { this.children.push(option); }
  append(...nodes) {
    for (const node of nodes) {
      if (node.fragment) this.append(...node.children.splice(0));
      else {
        node.remove?.();
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }
  prepend(...nodes) {
    for (const node of nodes.reverse()) {
      node.parentNode = this;
      this.children.unshift(node);
    }
  }
  insertBefore(node, before) {
    node.parentNode = this;
    const at = this.children.indexOf(before);
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  querySelectorAll(selector) {
    const tags = selector.toUpperCase().split(","), found = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (tags.includes(child.tagName)) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() {}
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createElementNS: (_, tag) => new Node(tag),
  createDocumentFragment: () => Object.assign(new Node("#fragment"), { fragment: true }),
  querySelector: () => null,
  body: new Node("body"),
};
globalThis.window = globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

const { soundTool } = await import("../src/tools/sound.js");

// The original implementations, kept here as the reference.
function originalWav(samples, rate) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
  return encodeWav([out], rate);
}
function originalDenoise(pcm, model) {
  const state = model.createDenoiseState(),
    size = model.frameSize;
  const frame = new Float32Array(size),
    out = new Float32Array(pcm.length),
    progress = [];
  for (let i = 0; i < pcm.length + 2 * size; i += size) {
    for (let j = 0; j < size; j++) frame[j] = (Number.isFinite(pcm[i + j]) ? pcm[i + j] || 0 : 0) * 32768;
    state.processFrame(frame);
    if (i >= 2 * size) for (let j = 0; j < size && i + j - 2 * size < out.length; j++) out[i + j - 2 * size] = frame[j] / 32768;
    if (i % (size * 300) === 0) progress.push(Math.min(1, i / pcm.length));
  }
  state.destroy();
  return { out, progress, silent: out.some((v) => Math.abs(v) > 1e-4) ? 0 : 1 };
}

const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

function random(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

// A stand-in for RNNoise with one frame of memory, so frame order and padding matter.
// sound.js keeps the first model it loads, so each run swaps the log instead.
let denoiserLog = [];
function noiseModel() {
  return {
    frameSize: 480,
    createDenoiseState() {
      const previous = new Float32Array(480);
      let frames = 0;
      return {
        processFrame(frame) {
          frames++;
          for (let j = 0; j < 480; j++) {
            const input = frame[j];
            frame[j] = previous[j] * 0.75 + input * 0.25 - (Object.is(input, -0) ? 1 : 0);
            previous[j] = input;
          }
        },
        destroy() { denoiserLog.push(frames); },
      };
    },
  };
}

async function cleanAudio(pcm, { abortAt } = {}) {
  const frames = (denoiserLog = []);
  globalThis.__testNoiseModel ??= noiseModel();
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm });
    }
  };
  const controller = new AbortController(),
    progress = [],
    files = [];
  let measured;
  const ctx = {
    tool: { id: "clean-audio" },
    signal: controller.signal,
    status(message, fraction) {
      assert.equal(message, "Quieting background noise…");
      progress.push(fraction);
      if (progress.length === abortAt) controller.abort(new Error("Stopped by test"));
    },
    measure: (...args) => (measured = args),
    url: (file) => (files.push(file), "blob:clean"),
    show() {},
    openLocal() {},
  };
  const done = soundTool(ctx, new File([], "fictional-podcast.wav"));
  return { done, frames, progress, files, measured: () => measured };
}

test("Clean audio writes the same WAV, progress and silence report as the two-frame reference loop", async () => {
  const next = random(5);
  const tone = (length) => new Float32Array(length).map((_, i) => 0.4 * Math.sin(i * 0.05) * next());
  const special = tone(480 * 3 + 9);
  special[3] = NaN;
  special[500] = -0;
  special[1000] = Infinity;
  const recordings = [
    new Float32Array([0.5]),
    tone(479),
    tone(480),
    tone(481),
    tone(480 * 300),
    tone(480 * 300 + 1),
    tone(480 * 612 + 173),
    new Float32Array(480 * 4 + 1),
    special,
  ];
  for (const pcm of recordings) {
    const input = pcm.slice();
    const run = await cleanAudio(pcm);
    await run.done;
    assert.deepEqual(run.frames, [Math.ceil(pcm.length / 480) + 2]);
    const expected = originalDenoise(pcm, noiseModel());
    assert.ok(same(new Uint8Array(pcm.buffer), new Uint8Array(input.buffer)), "input changed");
    assert.deepEqual(run.progress, expected.progress);
    assert.deepEqual(run.measured(), ["clean_audio_output", 1, expected.silent]);
    assert.equal(run.files[0].name, "fictional-podcast-clean.wav");
    assert.ok(same(await bytes(run.files[0]), await bytes(originalWav(expected.out, 48000))),
      "clean WAV differs for " + pcm.length + " samples");
  }
  // Stopping mid-way still releases the denoiser.
  const run = await cleanAudio(tone(480 * 700), { abortAt: 2 });
  await assert.rejects(run.done, /Stopped by test/);
  assert.equal(run.frames.length, 1);
});

async function bench(t, name, original, current, runs = 15) {
  const time = async (fn) => {
    for (let i = 0; i < 3; i++) await fn();
    const times = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      await fn();
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[runs >> 1];
  };
  const before = await time(original),
    after = await time(current);
  t.diagnostic(`${name}: ${before.toFixed(2)} ms -> ${after.toFixed(2)} ms (${(before / after).toFixed(1)}x)`);
}

// Frame copies only, with a trivial denoiser. The second loop is the shipped
// one; the test above proves the shipped tool matches the original output.
function copyFrames(pcm, padded) {
  const size = 480,
    frame = new Float32Array(size),
    out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length + 2 * size; i += size) {
    if (padded) {
      const read = Math.min(size, pcm.length - i);
      for (let j = 0; j < read; j++) frame[j] = (pcm[i + j] || 0) * 32768;
      if (read < size) frame.fill(0, Math.max(0, read));
    } else for (let j = 0; j < size; j++) frame[j] = (pcm[i + j] || 0) * 32768;
    for (let j = 0; j < size; j++) frame[j] *= 0.5;
    if (i >= 2 * size) for (let j = 0; j < size && i + j - 2 * size < out.length; j++) out[i + j - 2 * size] = frame[j] / 32768;
  }
  return out;
}

test("benchmark (reported, not asserted)", async (t) => {
  const next = random(3);
  const minute = new Float32Array(48000 * 60 + 123).map(() => next() * 0.8 - 0.4);
  assert.ok(same(new Uint8Array(copyFrames(minute, true).buffer), new Uint8Array(copyFrames(minute, false).buffer)));
  await bench(t, "Clean audio frame loop, 60 s at 48 kHz", () => copyFrames(minute, false), () => copyFrames(minute, true));
});
