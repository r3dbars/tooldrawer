// Find Video Moments and Remove Background Music once ran on Wasm and finished their runs as
// `none`. This opens the real panels on their real worker code, with only the ONNX session faked
// and counted, and compares what each run reports with what that session did.
import assert from "node:assert/strict";
import test from "node:test";
import { openHarness, until } from "./fixtures/telemetry/identify-speakers-harness.mjs";
import { checkReports } from "./reports.mjs";
import { createMomentsWorker, serializeFailure } from "../src/tools/find-moments/worker.js";
import { createMusicRunner, serializeWorkerError } from "../src/tools/remove-music/worker.js";
import { encodeStereoWav } from "../src/tools/remove-music/core.js";

// One vocabulary entry per token the worker always needs. No real tokenizer data.
const tokenizer = new TextEncoder().encode(JSON.stringify({
  model: { vocab: { "<|startoftext|>": 49406, "<|endoftext|>": 49407 }, merges: [] },
}));

function fakeModel({ failFetch, failRun } = {}) {
  const model = { fetches: 0, sessions: 0, runs: 0 };
  class Tensor {
    constructor(type, data, dims) { Object.assign(this, { type, data, dims }); }
    dispose() {}
  }
  model.options = {
    runtime: async () => ({ Tensor, InferenceSession: { async create(_bytes, options) {
      assert.deepEqual(options.executionProviders, ["wasm"], "the session these tools ask for");
      model.sessions++;
      return {
        inputNames: ["pixel_values", "input_ids", "attention_mask"],
        async run(feeds) {
          if (failRun) throw new Error("kernel failed");
          model.runs++;
          // SCNet returns eight stem planes, TinyCLIP one vector per picture.
          if (feeds.spec) return { y: new Tensor("float32", new Float32Array(feeds.spec.data.length * 4), []) };
          const count = feeds.pixel_values.dims[0];
          return { image_embeds: new Tensor("float32", new Float32Array(count * 4).fill(0.5), [count, 4]) };
        },
      };
    } } }),
    async fetchAsset(file, _signal, progress, note) {
      model.fetches++;
      note?.({ stage: "cache_miss" });
      if (failFetch) throw Object.assign(new Error("No connection"), { code: "offline", stage: "model_fetch" });
      progress?.(1);
      return file.endsWith("tokenizer.json") ? tokenizer : new Uint8Array(8);
    },
  };
  return model;
}

// Stands where the browser's worker is, and answers with the tool's own worker code.
function useWorker(t, tool, model) {
  const old = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  t.after(() => old ? Object.defineProperty(globalThis, "Worker", old) : delete globalThis.Worker);
  globalThis.Worker = class {
    constructor() {
      const post = data => queueMicrotask(() => this.onmessage?.({ data }));
      if (tool === "find-moments") {
        const handle = createMomentsWorker({ ...model.options, post });
        this.postMessage = ({ id, ...request }) => handle(request).then(out => post({ id, result: out.result ?? out }),
          error => post({ id, failure: serializeFailure(error, request.type === "init" ? "model_fetch" : "model_infer") }));
      } else {
        const runner = createMusicRunner({ ...model.options, post });
        this.postMessage = data => data.type === "separate" && runner.separate(data).then(
          result => post({ id: data.id, type: "done", result }),
          error => post({ id: data.id, type: "error", failure: serializeWorkerError(error) }));
      }
    }
    terminate() {}
  };
}

// A nine-second video that opens and seeks at once, unless `page.broken` says it cannot be played.
function useVideo(page) {
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    if (tag === "canvas") {
      node.getContext = () => ({ drawImage() {}, getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) });
      node.toDataURL = () => "data:,";
    }
    if (tag === "video") {
      let time = 0;
      Object.assign(node, { duration: 9, videoWidth: 64, videoHeight: 36,
        load() { if (this.src) queueMicrotask(() => page.broken ? this.onerror?.() : this.onloadedmetadata?.()); } });
      Object.defineProperty(node, "currentTime", { get: () => time, set(at) { time = at; queueMicrotask(() => node.onseeked?.()); } });
    }
    return node;
  };
}

const tone = Float32Array.from({ length: 44100 }, (_, i) => 0.3 * Math.sin(i / 20));
const inputs = {
  "find-moments": broken => new File([new Uint8Array(64)], broken ? "broken.mp4" : "example.mp4", { type: "video/mp4" }),
  "remove-music": broken => new File([broken ? new Uint8Array(64) : encodeStereoWav(tone, tone)], broken ? "broken.wav" : "example.wav", { type: "audio/wav" }),
};

// `open` gives the same panel a file and returns what that one run reported.
async function openPanel(t, tool, options) {
  const model = fakeModel(options), page = { broken: false };
  useWorker(t, tool, model);
  const h = await openHarness(t, { toolId: tool, useMockTimers: false });
  useVideo(page);
  checkReports(t, tool);
  async function open({ broken = false } = {}) {
    page.broken = broken;
    h.entries.length = 0;
    const rows = () => h.entries.map(({ event, action, fields }) => ({ event, action, ...fields }));
    h.drawer.acceptFiles([inputs[tool](broken)]);
    // Remove Background Music asks before it replaces a result nobody saved.
    h.openDialog()?.querySelectorAll("button").at(-1).click();
    await until(() => rows().some(row => row.event === "run_finished"), tool + " to finish");
    const all = rows();
    return { end: all.find(row => row.event === "run_finished"), loads: all.filter(row => row.event === "model_load") };
  }
  return { model, open };
}

async function runOnce(t, tool, { broken, ...options } = {}) {
  const { model, open } = await openPanel(t, tool, options);
  return { model, ...await open({ broken }) };
}

// A tool keeps its last backend for the page, so `none` can only be checked before its first load.
for (const tool of ["find-moments", "remove-music"]) {
  test(tool + " says none when a file it cannot open never reached the model", async t => {
    const { model, end, loads } = await runOnce(t, tool, { broken: true });
    assert.equal(end.action, "failed");
    assert.deepEqual([model.fetches, model.sessions, model.runs], [0, 0, 0]);
    assert.deepEqual(loads, []);
    assert.equal(end.backend, "none");
    assert.equal(end.load, undefined);
  });

  test(tool + " reports a result as wasm after its Wasm session ran", async t => {
    const { model, end, loads } = await runOnce(t, tool);
    assert.equal(end.action, "step_complete");
    assert.equal(model.sessions, 1);
    assert.ok(model.runs > 0, "the session computed the result");
    assert.equal(end.backend, "wasm");
    assert.deepEqual(loads.map(row => row.action),
      ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready", "first_infer"]);
    for (const row of loads) assert.deepEqual([row.backend, row.load], ["wasm", end.load]);
  });

  // These runs still name the backend they were loading for. The missing `first_infer` is what
  // says nothing was computed.
  for (const [name, options, sessions, stages] of [
    ["the download fails", { failFetch: true }, 0, ["start", "fetch_start", "failed"]],
    ["the session stops on its first run", { failRun: true }, 1,
      ["start", "fetch_start", "cache_miss", "fetch_done", "session_created", "ready"]],
  ]) test(`${tool} reports no first inference when ${name}`, async t => {
    const { model, end, loads } = await runOnce(t, tool, options);
    assert.equal(end.action, "failed");
    assert.deepEqual([model.sessions, model.runs], [sessions, 0]);
    assert.deepEqual(loads.map(row => row.action), stages);
    assert.deepEqual([end.backend, end.load], ["wasm", loads[0].load]);
  });

  // The backend and load stay the tool's last ones, as the telemetry reference says. So a count of
  // real inference uses `first_infer`, and this run must not add one.
  test(tool + " reports no new first inference when the next file cannot be opened", async t => {
    const { model, open } = await openPanel(t, tool);
    const first = await open();
    assert.equal(first.end.action, "step_complete");
    assert.equal(first.loads.filter(row => row.action === "first_infer").length, 1);
    const before = [model.fetches, model.sessions, model.runs];
    const next = await open({ broken: true });
    assert.equal(next.end.action, "failed");
    assert.notEqual(next.end.run, first.end.run);
    assert.deepEqual([model.fetches, model.sessions, model.runs], before, "nothing was loaded or computed");
    assert.deepEqual(next.loads, []);
    assert.deepEqual([next.end.backend, next.end.load], ["wasm", first.end.load]);
  });
}
