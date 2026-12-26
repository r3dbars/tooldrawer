// A failed search, comparison or save says so beside the result and keeps the
// result. These panels used to swallow the error, so a press did nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { openHarness, settle } from "./fixtures/telemetry/identify-speakers-harness.mjs";

const fakes = (globalThis.resultFailureFakes = {});
const moduleUrl = source => ({ shortCircuit: true, format: "module", url: "data:text/javascript," + encodeURIComponent(source) });

registerHooks({
  resolve(spec, context, next) {
    const from = context.parentURL || "";
    if (from.endsWith("/find-moments.js")) {
      if (spec === "./find-moments/media.js") return moduleUrl(`
        const f = globalThis.resultFailureFakes;
        export const resolveOrigin = () => "";
        export const createWorkerClient = () => ({ call: (type, data) => f.call(type, data), terminate() {} });
        export const loadVideoMetadata = async () => ({ duration: 20 });
        export const isAbortError = (error, signal) => !!signal?.aborted || error?.name === "AbortError";
        export const captureFramePng = () => f.frame();
        export const rasterReferenceImage = file => f.photo(file);
        export const trimMomentClip = null;
      `);
      if (spec === "./find-moments/scan.js") return moduleUrl(`
        export const scanFrames = async () => globalThis.resultFailureFakes.times.map((t, i) => ({
          t, embedding: Float32Array.from([i % 2, 1 - i % 2]), audioRms: 0.5, thumb: "",
        }));
      `);
    }
    if (from.endsWith("/remove-music.js") && spec === "./video-worker.js") return moduleUrl(`
      export const videoWorker = () => ({
        terminate() {},
        postMessage({ type, id, mixL, mixR }) {
          if (type !== "separate") return;
          queueMicrotask(() => this.onmessage({ data: { type: "done", id, result: {
            voiceL: mixL, voiceR: mixR, musicL: mixL.slice(), musicR: mixR.slice(), metrics: {},
          } } }));
        },
      });
    `);
    if (from.endsWith("/sound.js") && spec === "./verified-import.js") return moduleUrl(`
      export const forgetImport = () => {};
      export const deliveredImport = async () => ({ Rnnoise: { load: async () => ({
        frameSize: 480,
        createDenoiseState: () => ({ processFrame() { return 1; }, destroy() {} }),
      }) } });
    `);
    if (from.endsWith("/sound.js") && spec === "./encode-wav.js") {
      const real = next(spec, context);
      return moduleUrl(`
        import { encodeWav as real } from ${JSON.stringify(real.url)};
        export * from ${JSON.stringify(real.url)};
        export function encodeWav(...args) {
          if (globalThis.resultFailureFakes.encodeFails) throw new RangeError("Array buffer allocation failed");
          return real(...args);
        }
      `);
    }
    return next(spec, context);
  },
});

const blocked = () => { throw new DOMException("The download was blocked", "SecurityError"); };

async function open(t, id, run, file) {
  const cleanups = [];
  t.after(() => cleanups.forEach(fn => fn())); // before the harness takes its page away
  const h = await openHarness(t);
  await run({
    tool: { id },
    signal: new AbortController().signal,
    status() {},
    cleanup: fn => cleanups.push(fn),
    url: () => "blob:sample",
    show: (...nodes) => h.container.replaceChildren(...nodes),
    isStandalone: () => true,
  }, file);
  await settle();
  const text = () => h.container.textContent;
  return { ...h, text };
}

async function openMoments(t, times = [1, 6, 12, 17]) {
  Object.assign(fakes, { times, call: async () => ({}), frame: async () => null, photo: async () => { throw new Error("no photo"); } });
  const { runFindMoments } = await import("../src/tools/find-moments.js");
  const h = await open(t, "find-moments", runFindMoments, [new File([], "example.mp4", { type: "video/mp4" })]);
  const search = async words => {
    h.container.querySelector(".fm-query").value = words;
    h.container.querySelector(".fm-search").onsubmit({ preventDefault() {} });
    await settle();
  };
  const drop = async file => {
    h.container.querySelector(".fm").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files: [file] } }));
    await settle();
  };
  const cards = () => h.container.querySelectorAll(".fm-card").length;
  return { ...h, search, drop, cards };
}

test("Find Video Moments says when a description search fails, and the next one clears it", async t => {
  const h = await openMoments(t), before = h.cards();
  assert.ok(before);
  fakes.call = async () => { throw new Error("worker stopped"); };
  await h.search("a red shoe");
  assert.match(h.text(), /Could not search for that\. Press Find to try again\./);
  assert.equal(h.cards(), before, "the last results stay");
  assert.equal(h.findBtn("Find").disabled, false);
  fakes.call = async () => ({ embeddings: Float32Array.from([1, 0]) });
  await h.search("a red shoe");
  assert.doesNotMatch(h.text(), /Could not search/);
  assert.match(h.text(), /matching “a red shoe”/);
});

test("Find Video Moments says when a reference photo cannot be opened", async t => {
  const h = await openMoments(t), before = h.cards();
  await h.drop(new File(["x"], "example.heic", { type: "image/heic" }));
  assert.match(h.text(), /Could not match this photo\. Try a JPG, PNG or WebP\./);
  assert.equal(h.cards(), before);
  h.findBtn("Best moments").onclick();
  assert.doesNotMatch(h.text(), /Could not match/);
});

test("a search that failed after a newer choice leaves no message", async t => {
  const h = await openMoments(t), slow = Promise.withResolvers();
  fakes.call = () => slow.promise;
  await h.search("a red shoe");
  h.findBtn("Best moments").onclick();
  slow.reject(new Error("worker stopped"));
  await settle();
  assert.doesNotMatch(h.text(), /Could not search/);
});

test("Save frame says when the video has no picture to save", async t => {
  const h = await openMoments(t);
  await h.findBtn("Save frame").onclick();
  assert.match(h.text(), /Could not save this frame\. Try playing the video first\./);
  assert.equal(h.downloads.length, 0);
});

test("one best moment is counted in the singular", async t => {
  const h = await openMoments(t, [1]);
  assert.equal(h.cards(), 1);
  assert.match(h.text(), /1 best moment found/);
});

function decodeAs(t, samples, rate) {
  const old = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 1, length: samples.length, sampleRate: rate, duration: samples.length / rate, getChannelData: () => samples };
    }
  };
  t.after(() => { globalThis.OfflineAudioContext = old; });
}
const tone = rate => new Float32Array(rate).map((_, i) => 0.3 * Math.sin(i / 20));

test("Remove Background Music says when a save is blocked, and a later save clears it", async t => {
  decodeAs(t, tone(44100), 44100);
  const { runRemoveMusic } = await import("../src/tools/remove-music.js");
  const h = await open(t, "remove-music", runRemoveMusic, [new File([new Uint8Array(64)], "example.mp3", { type: "audio/mpeg" })]);
  h.setObjectUrlHook(blocked);
  for (const label of ["Save voice WAV", "Save music WAV"]) {
    h.findBtn(label).click();
    await settle();
    assert.match(h.text(), /Could not save this WAV\. Try again\./);
  }
  h.setObjectUrlHook(null);
  h.findBtn("Save voice WAV").click();
  await settle();
  assert.doesNotMatch(h.text(), /Could not save/);
  assert.deepEqual(h.downloads.map(d => d.download), ["example-voice.wav"]);
});

async function openClean(t) {
  fakes.encodeFails = false;
  decodeAs(t, tone(48000), 48000);
  const { soundTool } = await import("../src/tools/sound.js");
  return open(t, "clean-audio", soundTool, new File([new Uint8Array(64)], "example.mp3", { type: "audio/mpeg" }));
}

test("Clean Up Audio says when a save is blocked, and a later save clears it", async t => {
  const h = await openClean(t);
  h.setObjectUrlHook(blocked);
  h.findBtn("Save clean WAV").click();
  await settle();
  assert.match(h.text(), /Could not save this WAV\. Try again\./);
  h.setObjectUrlHook(null);
  h.findBtn("Save clean WAV").click();
  await settle();
  assert.doesNotMatch(h.text(), /Could not save/);
  assert.deepEqual(h.downloads.map(d => d.download), ["example-clean.wav"]);
});

test("Clean Up Audio returns to the version it can play when Original cannot be prepared", async t => {
  const h = await openClean(t);
  fakes.encodeFails = true;
  h.findBtn("Original").onclick();
  await settle();
  assert.match(h.text(), /Could not open that version\. Try again\./);
  assert.equal(h.findBtn("Cleaned").ariaPressed, "true", "the pressed button names what is playing");
  assert.equal(h.findBtn("Original").ariaPressed, "false");
  assert.ok(h.findBtn("Save clean WAV"));
  fakes.encodeFails = false;
  h.findBtn("Original").onclick();
  await settle();
  assert.equal(h.findBtn("Original").ariaPressed, "true");
  assert.doesNotMatch(h.text(), /Could not open/);
});
