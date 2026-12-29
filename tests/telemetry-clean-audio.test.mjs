// Clean Audio telemetry: denoiser load stages, decode and run failures with the
// original error, and WAV encode timing on the existing audio_control events.
// Everything is read from the in-memory diagnostics log; nothing is sent.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { validEvent } from "../src/worker/event-schema.js";

// sound.js loads RNNoise through the model mirror. Give every import a fresh mock module so
// a failed download in one test does not stay cached for the next. Its pinned
// hash check has its own tests, so import the mock directly here.
let imports = 0;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise?" + ++imports };
    if (specifier === "./verified-import.js") return { shortCircuit: true, url: "mock:verified-import" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:verified-import") {
      return { shortCircuit: true, format: "module", source: "export function forgetImport() {} export const deliveredImport = (model, stats) => {" +
          " if (globalThis.__mirrorFallback) Object.assign(stats, { mirror_fallback: true, fallback_reason: globalThis.__mirrorFallback });" +
          " return import(\"https://cdn.jsdelivr.net/npm/\" + model.npm + \"/\" + Object.keys(model.files)[0]); };" };
    }
    if (url.startsWith("mock:rnnoise")) {
      if (globalThis.__failDownload) throw new TypeError("Failed to fetch");
      return {
        shortCircuit: true,
        format: "module",
        source: "export const Rnnoise = { load: async () => globalThis.__loadNoise() };",
      };
    }
    return nextLoad(url, context);
  },
});

// Just enough DOM for Clean Audio to build and press its controls.
class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], parentNode: null, style: { setProperty() {} }, dataset: {},
      textContent: "", paused: true, currentTime: 0, duration: NaN, readyState: 0, listeners: {} });
    this.classList = { add() {}, remove() {} };
  }
  get firstChild() { return this.children[0] ?? null; }
  get childElementCount() { return this.children.length; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener() {}
  dispatch(type) { for (const fn of this.listeners[type] ?? []) fn({ type }); }
  append(...nodes) {
    for (const node of nodes) {
      node.remove?.();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() {}
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createElementNS: (_, tag) => new Node(tag),
  querySelector: () => null,
  getElementById: () => null,
  body: new Node("body"),
};
globalThis.window = globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

const { soundTool, mono } = await import("../src/tools/sound.js");
const { diagnosticLog } = await import("../src/ui/metrics.js");
const { setHostSave } = await import("../src/tools/controls.js");
setHostSave(() => Promise.resolve(true));

// sound.js keeps the first model it loads, so a failing frame is switched on through a global.
function noiseModel() {
  return {
    frameSize: 480,
    createDenoiseState: () => ({
      frames: 0,
      processFrame(frame) {
        if (this.frames++ === globalThis.__failFrame) throw new WebAssembly.RuntimeError("unreachable executed");
        for (let j = 0; j < frame.length; j++) frame[j] *= 0.5;
      },
      destroy() {},
    }),
  };
}

function decodeAs(pcm, error) {
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return error ? Promise.reject(error)
        : Promise.resolve({ numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm });
    }
  };
}

function run({ pcm = new Float32Array(48000).map((_, i) => 0.3 * Math.sin(i / 20)), abortAt, file } = {}) {
  decodeAs(pcm);
  const controller = new AbortController();
  let shown = [], steps = 0;
  const ctx = {
    tool: { id: "clean-audio" },
    signal: controller.signal,
    status() { if (++steps === abortAt) controller.abort(new Error("Stopped by test")); },
    measure() {},
    url: () => "blob:clean",
    show: (...nodes) => (shown = nodes),
    openLocal() {},
    cleanup() {},
  };
  const done = soundTool(ctx, file ?? new File([new Uint8Array(8)], "fictional-river-walk.wav"));
  return { done, shown: () => shown, ctx };
}

// Entries added while fn runs.
async function logged(fn) {
  const before = diagnosticLog().length;
  await fn();
  return diagnosticLog().slice(before);
}

const find = (all, event, action) => all.filter((e) => e.event === event && (!action || e.action === action));

test("a failed denoiser start reports each load stage and the original error", async () => {
  globalThis.__loadNoise = () => { throw new WebAssembly.CompileError("invalid magic number"); };
  const entries = await logged(() => assert.rejects(run().done, WebAssembly.CompileError));
  assert.deepEqual(find(entries, "model_load").map((e) => e.action), ["start", "fetch_start", "fetch_done", "failed"]);
  const failed = find(entries, "model_load", "failed")[0].fields;
  assert.equal(failed.model_id, "denoise");
  assert.equal(failed.backend, "wasm");
  assert.equal(failed.err_name, "CompileError");
  assert.equal(typeof failed.fetch_ms, "number");
  const [error] = find(entries, "error", "model_session");
  assert.equal(error.fields.model_id, "denoise");
  assert.equal(error.fields.err_name, "CompileError");
  assert.match(error.fields.err_msg, /invalid magic number/);
});

test("a failed denoiser download reports model_fetch and lets the next run try again", async t => {
  globalThis.__failDownload = true;
  t.after(() => { globalThis.__failDownload = false; });
  const entries = await logged(() => assert.rejects(run().done, error => {
    assert.equal(error[Symbol.for("td.reported")], true, "the drawer must not report the load failure again");
    return true;
  }));
  assert.deepEqual(find(entries, "model_load").map((e) => e.action), ["start", "fetch_start", "failed"]);
  const [error] = find(entries, "error", "model_fetch");
  assert.equal(error.fields.err_name, "TypeError");
  assert.equal(error.fields.err_code, "fetch_failed");
});

test("a fresh denoiser load marks ready and first inference once; a warm run adds no load events", async () => {
  globalThis.__loadNoise = () => noiseModel();
  // The module came from jsDelivr after the mirror copy failed its check.
  globalThis.__mirrorFallback = "hash_mismatch";
  const first = await logged(() => run().done);
  globalThis.__mirrorFallback = undefined;
  assert.deepEqual(find(first, "model_load").map((e) => e.action),
    ["start", "fetch_start", "fetch_done", "session_created", "ready", "first_infer"]);
  const ready = find(first, "model_load", "ready")[0].fields;
  assert.equal(typeof ready.load_ms, "number");
  assert.equal(typeof ready.session_ms, "number");
  assert.equal(ready.mirror_fallback, true);
  assert.equal(ready.fallback_reason, "hash_mismatch");
  assert.equal(ready.model_rev, "rnnoise-weights-2025-1-5");
  assert.equal(find(first, "model_load", "first_infer")[0].fields.model_id, "denoise");
  const second = await logged(() => run().done);
  assert.deepEqual(find(second, "model_load"), []);
});

test("unreadable and undecodable files report the browser's error and keep the readable message", async () => {
  decodeAs(null, new DOMException("Unable to decode audio data from canary-payload", "EncodingError"));
  let entries = await logged(() => assert.rejects(mono(new File([new Uint8Array(4)], "fictional.m4a"), 48000),
    /No readable audio track/));
  assert.equal(find(entries, "error", "input_decode")[0].fields.err_name, "EncodingError");
  assert.doesNotMatch(JSON.stringify(entries), /canary-payload|err_msg/);

  const unreadable = { arrayBuffer: () => Promise.reject(new DOMException("The file canary-payload could not be read", "NotReadableError")) };
  entries = await logged(() => assert.rejects(mono(unreadable, 48000), /No readable audio track/));
  assert.equal(find(entries, "error", "input_read")[0].fields.err_name, "NotReadableError");
  assert.doesNotMatch(JSON.stringify(entries), /canary-payload|err_msg/);

  decodeAs(new Float32Array(0));
  globalThis.OfflineAudioContext = class {
    decodeAudioData() { return Promise.resolve({ numberOfChannels: 0, length: 0, getChannelData() {} }); }
  };
  entries = await logged(() => assert.rejects(mono(new File([], "fictional-empty.wav"), 48000), /No audio/));
  assert.equal(find(entries, "error", "input_decode")[0].fields.err_name, "Error");
});

test("decode failures are marked reported so the drawer does not report the replacement again", async () => {
  const REPORTED = Symbol.for("td.reported");
  // A different browser error than the test above, so the 2 s dedupe does not hide it.
  decodeAs(null, new DOMException("The codec is not supported", "NotSupportedError"));
  const entries = await logged(async () => {
    const error = await mono(new File([new Uint8Array(4)], "fictional.m4a"), 48000).then(() => null, (e) => e);
    assert.equal(error.name, "EncodingError");
    assert.match(error.message, /No readable audio track/);
    assert.equal(error[REPORTED], true);
  });
  const errors = find(entries, "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].fields.err_name, "NotSupportedError");

  globalThis.OfflineAudioContext = class {
    decodeAudioData() { return Promise.resolve({ numberOfChannels: 0, length: 0, getChannelData() {} }); }
  };
  const empty = await mono(new File([], "fictional-empty.wav"), 48000).then(() => null, (e) => e);
  assert.equal(empty[REPORTED], true);
  assert.equal(empty.name, "EncodingError", "ask for a replacement instead of retrying an empty decode");
});

test("a blocked play in sound.js uses the shared player classification", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/tools/sound.js", import.meta.url), "utf8");
  const body = source.slice(source.indexOf("function play(media)"), source.indexOf("const CLEAN"));
  assert.match(body, /playFailed\(e\)/);
  assert.doesNotMatch(body, /reportError\(/);
  const { playFailed } = await import("../src/tools/transport.js");
  const sent = [];
  playFailed(new DOMException("play() blocked", "NotAllowedError"), (stage, err) => sent.push([stage, err.code]));
  assert.deepEqual(sent, [["playback", "autoplay_blocked"]]);
});

test("a denoiser crash mid-file reports model_infer; stopping the run reports nothing", async () => {
  globalThis.__loadNoise = () => noiseModel();
  globalThis.__failFrame = 3;
  let entries = await logged(() => assert.rejects(run().done, WebAssembly.RuntimeError));
  globalThis.__failFrame = undefined;
  const [error] = find(entries, "error", "model_infer");
  assert.equal(error.fields.err_name, "RuntimeError");
  assert.equal(error.fields.model_id, "denoise");
  assert.equal(error.fields.tool, "clean-audio");

  entries = await logged(() => assert.rejects(run({ pcm: new Float32Array(48000 * 20), abortAt: 1 }).done, /Stopped by test/));
  assert.deepEqual(find(entries, "error"), []);
});

test("save and transcribe carry the WAV encode time once; shorten carries the cut count", async () => {
  globalThis.__loadNoise = () => noiseModel();
  // Speech, a 2 s pause, then speech again, so Shorten finds one cut.
  const pcm = new Float32Array(48000 * 4);
  for (let i = 0; i < pcm.length; i++) if (i < 48000 || i >= 48000 * 3) pcm[i] = 0.3 * Math.sin(i / 20);
  const page = run({ pcm });
  await page.done;
  const [, , keys, more] = page.shown();
  const download = keys.children[0];
  const [edit, transcribe] = more.children[1].children;

  let entries = await logged(() => download.dispatch("click"));
  const saved = find(entries, "audio_control", "save_clean")[0].fields;
  assert.equal(typeof saved.encode_ms, "number");
  entries = await logged(() => download.dispatch("click"));
  assert.equal(find(entries, "audio_control", "save_clean")[0].fields.encode_ms, undefined, "encode time is sent once");

  entries = await logged(() => edit.onclick());
  const shorten = find(entries, "audio_control", "shorten")[0].fields;
  assert.equal(shorten.count, 1);
  assert.equal(typeof shorten.ms, "number");
  entries = await logged(() => transcribe.onclick());
  assert.equal(typeof find(entries, "audio_control", "transcribe_shortened")[0].fields.encode_ms, "number");
  entries = await logged(() => edit.onclick());
  assert.deepEqual(find(entries, "audio_control").map((e) => e.action), ["undo_shorten", "compare_clean"]);

  // The collector accepts the added fields on audio_control.
  const base = { tool: "clean-audio", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID(), event: "audio_control" };
  assert.ok(validEvent({ ...base, action: "save_clean", encode_ms: 12 }));
  assert.ok(validEvent({ ...base, action: "shorten", count: 3, ms: 40 }));
});

test("no error carries file names or audio", () => {
  const text = JSON.stringify(diagnosticLog());
  assert.doesNotMatch(text, /fictional/);
});
