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
        export const loadVideoMetadata = async () => ({ duration: 20, width: 640, height: 360, start: 0 });
        export const isAbortError = (error, signal) => !!signal?.aborted || error?.name === "AbortError";
        export const captureFramePng = (...args) => f.frame(...args);
        export const rasterReferenceImage = file => f.photo(file);
        export const trimMomentClip = (...args) => f.clip(...args);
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
  const interrupts = [];
  t.after(() => cleanups.forEach(fn => fn())); // before the harness takes its page away
  const h = await openHarness(t);
  await run({
    tool: { id },
    signal: new AbortController().signal,
    status() {},
    cleanup: fn => cleanups.push(fn),
    onInterrupt: fn => interrupts.push(fn),
    url: () => "blob:sample",
    show: (...nodes) => h.container.replaceChildren(...nodes),
    isStandalone: () => true,
  }, file);
  await settle();
  const text = () => h.container.textContent;
  return { ...h, text, leave: () => interrupts.forEach(fn => fn()) };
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
  const drop = async (...files) => {
    h.container.querySelector(".fm").dispatchEvent(Object.assign(new Event("drop"), { dataTransfer: { files } }));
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
  assert.match(h.text(), /\d moments? found/);
});

test("Find Video Moments says when a reference photo cannot be opened", async t => {
  const h = await openMoments(t), before = h.cards();
  await h.drop(new File(["x"], "example.heic", { type: "image/heic" }));
  assert.match(h.text(), /Could not match this photo\. Try a JPG, PNG, WebP or HEIC\./);
  fakes.photo = async () => { throw Object.assign(new Error("no HEVC"), { name: "HeicUnsupportedError" }); };
  // Some computers give an iPhone photo no type, so its name has to do.
  await h.drop(new File(["x"], "IMG_0001.HEIC"));
  assert.match(h.text(), /can’t open HEIC photos\. Export a JPEG copy/);
  assert.equal(h.cards(), before);
  h.findBtn("Best moments").onclick();
  assert.doesNotMatch(h.text(), /Could not match/);
});

test("a group of dropped files never silently picks a reference photo", async t => {
  const h = await openMoments(t), before = h.cards();
  let reads = 0;
  fakes.photo = () => { reads++; throw new Error("unexpected read"); };
  const photo = new File(["a"], "one.png", { type: "image/png" });
  for (const other of [new File(["b"], "two.jpg"), new File(["c"], "clip.mp4")]) {
    await h.drop(other, photo);
    assert.equal(reads, 0);
    assert.match(h.text(), /Choose one file at a time\./);
    assert.equal(h.cards(), before);
  }
  h.findBtn("Best moments").onclick();
  assert.doesNotMatch(h.text(), /Choose one file at a time/);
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

test("changing the clip window follows the selected hit through a merge and back", async t => {
  const h = await openMoments(t, [1, 3, 7, 12, 19]);
  fakes.call = async () => ({ embeddings: Float32Array.from([0, 1]) });
  await h.search("a red shoe");
  const cards = () => h.container.querySelectorAll(".fm-card-main");
  const selected = () => cards().findIndex(card => card.getAttribute("aria-pressed") === "true");
  assert.equal(cards().length, 3);
  await cards()[1].onclick();
  assert.equal(selected(), 1);
  h.findBtn("±5s").click();
  assert.equal(cards().length, 2);
  assert.equal(selected(), 0, "the first two hits now share a clip");
  const saved = [];
  fakes.clip = async (_file, start, end) => { saved.push([start, end]); return null; };
  await h.findBtn("Save clip").onclick();
  assert.deepEqual(saved, [[0, 12]]);
  h.findBtn("±2s").click();
  assert.equal(selected(), 1, "the same hit is selected after shortening the clips");
});

test("changing the clip window cannot start a second frame or clip export", async t => {
  const h = await openMoments(t), pending = Promise.withResolvers();
  fakes.clip = fakes.frame = () => pending.promise;
  const frame = h.findBtn("Save frame"), clip = h.findBtn("Save clip");
  const saving = [frame.onclick(), clip.onclick()];
  assert.ok(frame.disabled && clip.disabled);
  h.findBtn("±5s").click();
  assert.ok(frame.disabled && clip.disabled, "the in-flight saves still own their buttons");
  pending.resolve(null);
  await Promise.all(saving);
  assert.ok(!frame.disabled && !clip.disabled);
});

for (const type of ["clip", "frame"]) {
  test(`an abandoned moment ${type} cannot download or unlock a newer save`, async t => {
    const h = await openMoments(t);
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const signals = [];
    fakes[type] = (...args) => {
      signals.push(args.findLast(arg => arg instanceof AbortSignal));
      return signals.length === 1 ? first.promise : second.promise;
    };
    const button = h.findBtn("Save " + type);
    const original = button.onclick();
    h.leave();
    assert.equal(signals[0].aborted, true);
    assert.equal(button.disabled, false);
    const retry = button.onclick();
    const result = type === "frame" ? new Blob(["frame"]) : { blob: new Blob(["clip"]), ext: "mp4" };
    first.resolve(result);
    await original;
    assert.equal(button.disabled, true);
    assert.equal(h.downloads.length, 0);
    second.resolve(result);
    await retry;
    assert.equal(button.disabled, false);
    assert.equal(h.downloads.length, 1);
  });
}

test("a late moment search cannot replace the results after leaving", async t => {
  const h = await openMoments(t), slow = Promise.withResolvers();
  fakes.call = () => slow.promise;
  await h.search("a red shoe");
  h.leave();
  assert.equal(h.findBtn("Find").disabled, false);
  slow.resolve({ embeddings: Float32Array.from([1, 0]) });
  await settle();
  assert.doesNotMatch(h.text(), /1 moment found|[2-9] moments found/);
  assert.match(h.text(), /best moments found/);
});

test("one best moment is counted in the singular", async t => {
  const h = await openMoments(t, [1]);
  assert.equal(h.cards(), 1);
  assert.match(h.text(), /1 best moment found/);
});

test("moment cards keep the half-second boundaries of the saved clip", async t => {
  const h = await openMoments(t, [4.5]);
  assert.equal(h.container.querySelector(".fm-time").textContent, "0:02.5 – 0:06.5");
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
