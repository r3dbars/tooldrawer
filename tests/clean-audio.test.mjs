// Unit tests for Clean Audio fixes in src/tools/sound.js:
// 1. Pre-read 200 MB file size guard and iPhone/Safari .mov/.mp4 AAC ADTS fallback.
// 2. Equal-loudness A/B gain matching across voiced speech frames with safe peak ceiling.
// 3. comparison seek during a source swap, superseded Blob URL revocation, and result note syncing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { pcm16, scaledSamples, syntheticRecording } from "./clean-audio-fixtures.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise-clean-audio" };
    if (specifier === "./verified-import.js") return { shortCircuit: true, url: "mock:verified-import-clean-audio" };
    if (specifier === "mediabunny") return { shortCircuit: true, url: "mock:unused-decoder" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    // The stereo recording reaches long-clean.js already decoded.
    if (url === "mock:unused-decoder") return { shortCircuit: true, format: "module",
      source: "export let Input, BlobSource, ALL_FORMATS, AudioBufferSink, EncodedPacketSink;" };
    if (url === "mock:verified-import-clean-audio") {
      return {
        shortCircuit: true,
        format: "module",
        source: `export const deliveredImport = (model) => import(model.npm);
          export const verifiedImport = () => ({ longClean: () => globalThis.__streamedClean });
          export function forgetImport() {}`,
      };
    }
    if (url === "mock:rnnoise-clean-audio") {
      return {
        shortCircuit: true,
        format: "module",
        source: `export const Rnnoise = { load: async () => ({
          frameSize: 480,
          createDenoiseState() {
            let held = new Float32Array(480), delayed = new Float32Array(480), broken = false;
            return {
              processFrame(frame) {
                const mode = globalThis.__cleanAudioMock ?? { scale: 0.5, voice: 0.9 };
                // Like the real model, never recover from a sample that is not finite.
                broken ||= !frame.every(Number.isFinite);
                if (broken) return frame.fill(NaN), NaN;
                const next = frame.map(v => v * mode.scale);
                frame.set(delayed);
                delayed = held;
                held = next;
                return mode.voice;
              },
              destroy() { globalThis.__cleanAudioMock?.finished?.(); },
            };
          },
        }) };`,
      };
    }
    return nextLoad(url, context);
  },
});

class FakeNode {
  constructor(tag) {
    Object.assign(this, {
      tagName: tag.toUpperCase(),
      children: [],
      parentNode: null,
      style: { setProperty() {} },
      dataset: {},
      textContent: "",
      paused: true,
      currentTime: 0,
      duration: NaN,
      readyState: 0,
      listeners: {},
      onloadedmetadata: null,
      _src: "",
      srcEvents: [],
    });
    this.classList = { add() {}, remove() {}, toggle() {} };
    if (this.tagName === "AUDIO") {
      Object.defineProperty(this, "src", {
        get() { return this._src; },
        set(v) {
          this.srcEvents.push({ src: v, hasMetadataHandler: typeof this.onloadedmetadata === "function" });
          this._src = v;
        },
        configurable: true,
      });
    }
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
  createElement: (tag) => new FakeNode(tag),
  createElementNS: (_, tag) => new FakeNode(tag),
  querySelector: () => null,
  getElementById: () => null,
  body: new FakeNode("body"),
};
globalThis.window = globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

const { mono, compareGain, soundTool, MAX_AUDIO_FILE_BYTES } = await import("../src/tools/sound.js");
const { keepVoice } = await import("../src/tools/voice-mix.js");

const cameraClip = readFileSync(new URL("./fixtures/camera-clip.mov", import.meta.url));

test("mono preserves speech from an inverted stereo pair without discarding ordinary stereo", async t => {
  const previous = globalThis.OfflineAudioContext;
  t.after(() => { globalThis.OfflineAudioContext = previous; });
  const left = Float32Array.of(0, 0.25, -0.5, 0.75, -0.25);
  let right;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      const channels = [left.slice(), right];
      return { length: left.length, numberOfChannels: 2, getChannelData: ch => channels[ch] };
    }
  };
  const file = new File(["stereo"], "stereo.wav");
  right = left.map(value => -value);
  assert.deepEqual(await mono(file, 48000), left);
  // A real decoder can round negative 16-bit PCM differently from positive.
  right = left.map(value => -value + value / 32768);
  assert.deepEqual(await mono(file, 48000), left);
  // Even a short independent passage means the channels are different tracks.
  right = left.map(value => -value);
  right[4] = 0.5;
  assert.deepEqual(await mono(file, 48000), Float32Array.of(0, 0, 0, 0, 0.125));
  // Clean Up Audio asks for both sides, so a voice on one of them keeps its place and its level.
  right = new Float32Array(5);
  const kept = await mono(file, 48000, Infinity, "", undefined, true);
  assert.deepEqual([0, 1].map(c => kept.getChannelData(c)), [left, right]);
});

test("mono rejects files over 200 MB before reading file bytes", async () => {
  assert.equal(MAX_AUDIO_FILE_BYTES, 200 * 1024 * 1024);
  let reads = 0;
  const huge = {
    size: MAX_AUDIO_FILE_BYTES + 1,
    arrayBuffer() {
      reads++;
      return Promise.resolve(new ArrayBuffer(8));
    },
  };
  const err = await mono(huge, 48000).then(() => null, (e) => e);
  assert.equal(err?.code, "too_large");
  assert.match(err?.message, /200 MB/);
  assert.equal(reads, 0, "huge file must not be read into memory");
});

test("mono falls back to audioFallback on .mov/.mp4 decode failure without eager buffer doubling", async () => {
  let reads = 0;
  const decodedInputs = [];
  const sampleOut = new Float32Array(1600).fill(0.2);

  globalThis.OfflineAudioContext = class {
    decodeAudioData(buf) {
      decodedInputs.push(new Uint8Array(buf));
      if (decodedInputs.length === 1) {
        return Promise.reject(new DOMException("WebKit rejected container", "EncodingError"));
      }
      return Promise.resolve({ numberOfChannels: 1, length: sampleOut.length, getChannelData: () => sampleOut });
    }
  };

  const movFile = {
    size: cameraClip.byteLength,
    async arrayBuffer() {
      reads++;
      return cameraClip.buffer.slice(cameraClip.byteOffset, cameraClip.byteOffset + cameraClip.byteLength);
    },
  };

  const pcm = await mono(movFile, 48000);
  assert.equal(pcm.length, sampleOut.length);
  assert.equal(reads, 2, "re-reads file only in the catch fallback");
  assert.equal(decodedInputs.length, 2);
  // Second decode received an ADTS stream (syncword 0xff 0xf1).
  assert.equal(decodedInputs[1][0], 0xff);
  assert.equal(decodedInputs[1][1] & 0xf6, 0xf0);

  // Normal success path reads the file only once.
  let normalReads = 0;
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ numberOfChannels: 1, length: sampleOut.length, getChannelData: () => sampleOut });
    }
  };
  const okFile = {
    size: 1024,
    async arrayBuffer() {
      normalReads++;
      return new ArrayBuffer(1024);
    },
  };
  await mono(okFile, 48000);
  assert.equal(normalReads, 1, "happy path reads arrayBuffer once");
});

test("compareGain matches voiced speech RMS, ignores noisy pauses, and clamps safely", () => {
  const frame = 480;
  const n = frame * 4;
  const original = new Float32Array(n);
  const clean = new Float32Array(n);
  // Frames 0-1: loud noise pause (unvoiced), frames 2-3: voiced speech where clean is half level.
  for (let i = 0; i < frame * 2; i++) {
    original[i] = 0.8 * Math.sin(i / 5);
    clean[i] = 0;
  }
  for (let i = frame * 2; i < n; i++) {
    original[i] = 0.4 * Math.sin(i / 12);
    clean[i] = 0.2 * Math.sin(i / 12);
  }
  const voice = Float32Array.of(0, 0, 0.9, 0.9);
  const g = compareGain(clean, original, voice, frame);
  assert.ok(Math.abs(g - 0.5) < 0.01, `expected ~0.5, got ${g}`);

  // No voiced frames leaves gain at 1.
  assert.equal(compareGain(clean, original, new Float32Array(4), frame), 1);

  // Lower clamp at 0.25.
  const quietClean = Float32Array.from(original, (v) => v * 0.05);
  assert.equal(compareGain(quietClean, original, Float32Array.of(1, 1, 1, 1), frame), 0.25);

  // Upper clamp at 2.5 when peak allows.
  const softOrig = Float32Array.from({ length: frame * 2 }, (_, i) => 0.1 * Math.sin(i / 10));
  const louderClean = Float32Array.from(softOrig, (v) => v * 4);
  assert.equal(compareGain(louderClean, softOrig, Float32Array.of(1, 1), frame), 2.5);

  // Peak ceiling prevents clipping when boosting a hot original.
  const hotOrig = Float32Array.from({ length: frame * 2 }, (_, i) => 0.6 * Math.sin(i / 10));
  const hotClean = Float32Array.from(hotOrig, (v) => Math.min(1, Math.max(-1, v * 2)));
  const hotGain = compareGain(hotClean, hotOrig, Float32Array.of(1, 1), frame);
  assert.ok(hotGain * 0.6 <= 0.991, `boosted peak would clip: ${hotGain * 0.6}`);
});

test("Clean Audio applies equal-loudness gain, keeps the clock steady during a source swap, revokes old URL, and syncs result note", async (t) => {
  const origAudioCtx = globalThis.AudioContext;
  const origRevoke = URL.revokeObjectURL;
  const revoked = [];
  URL.revokeObjectURL = (u) => revoked.push(u);

  const gains = [];
  globalThis.AudioContext = class {
    constructor() { this.state = "running"; this.currentTime = 0; this.destination = {}; }
    createChannelSplitter() { return { connect() {} }; }
    createGain() {
      const g = {
        gain: {
          value: 0,
          setValueAtTime(v) { this.value = v; },
          setTargetAtTime(v) { this.value = v; },
        },
        connect() {},
      };
      gains.push(g);
      return g;
    }
    createMediaElementSource() { return { connect() {} }; }
    suspend() { return Promise.resolve(); }
    resume() { return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  };

  t.after(() => {
    globalThis.AudioContext = origAudioCtx;
    URL.revokeObjectURL = origRevoke;
    delete globalThis.__cleanAudioMock;
  });

  // Speech, 2 s pause, speech so Shorten pauses finds 1 cut.
  const pcm = new Float32Array(48000 * 4);
  for (let i = 0; i < pcm.length; i++) {
    if (i < 48000 || i >= 48000 * 3) pcm[i] = 0.4 * Math.sin(i / 20);
  }
  globalThis.__cleanAudioMock = { scale: 0.5, voice: 0.9 };
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({ numberOfChannels: 1, length: pcm.length, getChannelData: () => pcm });
    }
  };

  let shown = [], urlCount = 0;
  const ctx = {
    tool: { id: "clean-audio" },
    signal: new AbortController().signal,
    status() {},
    measure() {},
    url: () => "blob:url-" + ++urlCount,
    show: (...nodes) => (shown = nodes),
    openLocal() {},
    cleanup() {},
  };

  await soundTool(ctx, new File([new Uint8Array(16)], "fictional-memo.wav"));
  const [compare, deck, , next] = shown;
  const [beforeBtn, afterBtn] = compare.children;
  const player = deck.children.find((c) => c.tagName === "AUDIO");
  const resultNote = deck.children[1].children.find((c) => c.className === "note");
  const [editBtn] = next.children;

  // Simulate already-loaded mono clean preview paused at 1.75 s (readyState = 4).
  player.readyState = 4;
  player.currentTime = 1.75;
  player.duration = 4;
  player.paused = true;
  player.dispatch("seeked");
  const readout = deck.children[1].children.find(c => c.className === "timecode");
  const seek = deck.children[0].children.find(c => c.className === "scrub");
  assert.equal(readout.textContent, "0:01 / 0:04");
  assert.equal(Number(seek.value), 438);

  // Switching to Original builds comparison, revokes old clean.src, attaches
  // onloadedmetadata BEFORE swapping src, and applies equal-loudness gain.
  await beforeBtn.onclick();
  assert.equal(revoked.includes("blob:url-1"), true, "superseded mono clean blob URL is revoked");
  const swap = player.srcEvents.at(-1);
  assert.equal(swap.src, "blob:url-2");
  assert.equal(swap.hasMetadataHandler, true, "onloadedmetadata attached before swapping src");
  // Simulate async reload resetting currentTime to 0, then loadedmetadata firing.
  player.currentTime = 0;
  player.duration = NaN;
  player.readyState = 0;
  player.dispatch("pause");
  assert.equal(readout.textContent, "0:01 / 0:04");
  assert.equal(Number(seek.value), 438);
  player.duration = 4;
  player.readyState = 1;
  player.onloadedmetadata();
  player.dispatch("loadedmetadata");
  assert.equal(player.currentTime, 1.75, "seek position restored after metadata loads");

  // Equal-loudness gain: clean is ~0.6 of original (0.5 + 0.1 keepVoice), not raw 1.0.
  assert.equal(gains[0].gain.value, 0);
  assert.ok(gains[1].gain.value > 0.5 && gains[1].gain.value < 0.7, `expected matched gain ~0.6, got ${gains[1].gain.value}`);

  // Shorten pauses shows "X.X seconds shorter", then clears it on Cleaned/Original and restores on Shortened.
  await editBtn.onclick();
  assert.match(resultNote.textContent, /^\d+\.\d seconds shorter\.$/);
  const savedText = resultNote.textContent;
  const shorterBtn = compare.children[2];
  afterBtn.onclick();
  assert.equal(resultNote.textContent, "", "saved duration clears on Cleaned");
  beforeBtn.onclick();
  assert.equal(resultNote.textContent, "", "saved duration clears on Original");
  shorterBtn.onclick();
  assert.equal(resultNote.textContent, savedText, "saved duration returns on Shortened");

  // Silent output warning is preserved across switches and Shorten pauses with no cuts.
  globalThis.__cleanAudioMock = { scale: 0, voice: 0 };
  await soundTool(ctx, new File([new Uint8Array(16)], "fictional-silent.wav"));
  const [silentCompare, silentDeck, silentKeys, silentNext] = shown;
  const [silentOrigBtn, silentCleanBtn] = silentCompare.children;
  const silentNote = silentDeck.children.find((c) => c.className === "note");
  const [silentEditBtn, silentTranscribe] = silentNext.children;

  assert.equal(silentTranscribe.disabled, true);
  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  silentOrigBtn.onclick();
  assert.equal(silentTranscribe.disabled, true, "Transcribe always takes the cleaned one");
  assert.equal(silentKeys.firstChild.firstChild.textContent, "Save clean WAV");
  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  silentCleanBtn.onclick();
  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  await silentEditBtn.onclick();
  assert.match(silentNote.textContent, /cleaned track sounds silent/, "silent warning is preserved when no long pauses found");
  assert.match(silentNote.textContent, /No long pauses found/);
});

test("Clean Up Audio rejects silent and partial examples but allows the same recordings as uploads", async t => {
  const { checkReports } = await import("./reports.mjs");
  checkReports(t, "clean-audio");
  const previous = globalThis.OfflineAudioContext;
  t.after(() => { globalThis.OfflineAudioContext = previous; });
  let shown = 0, samples;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      return { numberOfChannels: 1, length: samples.length, getChannelData: () => samples };
    }
  };
  const ctx = {
    signal: new AbortController().signal, tool: { id: "clean-audio" },
    show() { shown++; }, status() {}, cleanup() {}, url() { return "blob:demo"; },
  };
  const file = new File(["sample"], "street.m4a");
  for (samples of [new Float32Array(6 * 48000), new Float32Array(48000).fill(0.1)]) {
    await assert.rejects(soundTool({ ...ctx, isSample: true }, file), { name: "EncodingError" });
    await soundTool(ctx, file);
  }
  samples = new Float32Array(6 * 48000).fill(0.125);
  await soundTool({ ...ctx, isSample: true }, file);
  assert.equal(shown, 3);
});

test("a stored recording saves, shortens and transcribes its own WAV, never the display peaks or an oversized file", async t => {
  const { checkReports } = await import("./reports.mjs");
  const { MAX_FILE_MB } = await import("../src/tools/limits.js");
  const { encodeWav } = await import("../src/tools/encode-wav.js");
  checkReports(t, "clean-audio");
  globalThis.HTMLMediaElement = class {};
  t.after(() => {
    delete globalThis.HTMLMediaElement;
    delete globalThis.__streamedClean;
  });
  const track = value => ({
    file: new File([encodeWav([new Int16Array(4800).fill(value)], 48000)], "track.wav", { type: "audio/wav" }),
    peaks: [0.1], frames: 4800, seconds: 0.1,
  });
  const clean = track(4231), original = track(8000), shortened = track(1200), speech = [];
  globalThis.__streamedClean = {
    clean, original, gain: 1, silent: false,
    async shorten() { this.shortened = shortened; return { audio: shortened.peaks, cuts: 1, removedSeconds: 2 }; },
    async speech(name) { speech.push(name); return this[name].file; },
  };
  const input = new File([], "fictional-long-voice.wav");
  Object.defineProperty(input, "size", { value: MAX_AUDIO_FILE_BYTES + 1 });
  const opened = [];
  let shown;
  const ctx = {
    tool: { id: "clean-audio" }, signal: new AbortController().signal,
    status() {}, url: () => "blob:preview", cleanup() {},
    show: (...nodes) => { shown = nodes; }, openLocal: (id, file) => opened.push({ id, file }),
  };
  await soundTool(ctx, input);
  const [compare, , keys, next] = shown;
  const [edit, transcribe] = next.children;
  assert.deepEqual(next.children.map(node => node.textContent), ["Shorten pauses", "Transcribe"]);
  await transcribe.onclick();
  await compare.children[0].onclick();
  await transcribe.onclick();
  await edit.onclick();
  assert.equal(keys.firstChild.firstChild.textContent, "Save shortened WAV");
  await transcribe.onclick();
  assert.deepEqual(speech, ["clean", "clean", "shortened"], "listening to Original changes nothing");
  for (const [index, name, track] of [[0, "clean", clean], [1, "clean", clean], [2, "shortened", shortened]]) {
    assert.equal(opened[index].id, "transcribe");
    assert.equal(opened[index].file.name, `fictional-long-voice-${name}.wav`);
    assert.deepEqual(await opened[index].file.arrayBuffer(), await track.file.arrayBuffer());
  }
  clean.frames = MAX_FILE_MB * 2 ** 19 + 1;
  await soundTool(ctx, input);
  assert.deepEqual(shown[3].children.map(node => node.textContent), ["Shorten pauses"]);
  assert.match(shown[1].children.find(node => node.className === "note").textContent, /split it/);
});

// Hum under speech with a pause, ending part way through a frame.
const speech = syntheticRecording((i, pitch) =>
  0.1 * Math.sin(2 * Math.PI * 60 * i / 48000) + (i % 96000 < 60000 ? 0.4 * Math.sin(i / pitch) * Math.sin(i / 3000) : 0));
function speechWithHum(seconds, pitch = 20) {
  return speech(48000 * seconds + 173, pitch);
}

// One job with its own signal, as studio.js gives each file.
function job(pcm, right) {
  const controller = new AbortController(), files = [], shown = [];
  let decoded = false;
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      const samples = decoded ? null : pcm.slice();
      decoded = true;
      return Promise.resolve({ numberOfChannels: right ? 2 : 1, length: pcm.length, getChannelData: c => c ? right : samples });
    }
  };
  const ctx = {
    tool: { id: "clean-audio" },
    signal: controller.signal,
    status() { controller.signal.throwIfAborted(); },
    measure() {},
    url(file) { controller.signal.throwIfAborted(); files.push(file); return "blob:" + files.length; },
    show(...nodes) { controller.signal.throwIfAborted(); shown.push(nodes); },
    openLocal() {},
    cleanup() {},
  };
  return { ctx, controller, files, shown, done: soundTool(ctx, new File([new Uint8Array(16)], "fictional-porch.wav")) };
}
const wavBytes = async file => Buffer.from(await file.arrayBuffer());

test("Web Audio keeps both stored tracks at the chosen speed across a seek", { timeout: 5000 }, async t => {
  const { checkReports } = await import("./reports.mjs");
  checkReports(t, "clean-audio");
  const { AudioContext, OfflineAudioContext } = globalThis;
  t.after(() => {
    Object.assign(globalThis, { AudioContext, OfflineAudioContext });
    delete globalThis.__SITE_BUILD__;
  });
  globalThis.__SITE_BUILD__ = true; // Use the real stored WAV player.
  const live = new Set();
  let now = 0, queued;
  globalThis.AudioContext = class {
    state = "running";
    get currentTime() { return now; }
    createChannelSplitter() { return { connect() {} }; }
    createGain() { return { gain: { setTargetAtTime() {} }, connect() {} }; }
    createBuffer(_, length) { return { length, getChannelData: () => new Float32Array(length) }; }
    createBufferSource() {
      return {
        playbackRate: { value: 1 }, connect() {}, disconnect() {}, stop() { live.delete(this); },
        start(when) { this.when = when; live.add(this); if (live.size === 4) queued?.(); },
      };
    }
  };
  // Two windows, each with Cleaned and Original starting together.
  async function schedule() {
    if (live.size < 4) await new Promise(resolve => { queued = resolve; });
    return [...live].map(node => [node.when, node.playbackRate.value]);
  }
  const left = speechWithHum(12), run = job(left, speechWithHum(12, 31));
  run.ctx.cleanup = fn => t.after(fn);
  await run.done;
  const player = run.shown[0][1].children.find(node => node.tagName === "AUDIO");
  t.after(() => { player.pause(); player.dispatch("emptied"); });
  player.error = { code: 4 };
  player.dispatch("error");
  player.playbackRate = 1.25;
  await player.play();
  await schedule();
  now = 1;
  assert.equal(player.currentTime, 1.25);
  player.currentTime = 3;
  assert.deepEqual(await schedule(), [[1, 1.25], [1, 1.25], [5, 1.25], [5, 1.25]]);
  assert.equal([...live].at(-1).buffer.length, left.length - 8 * 48000);
  now = 3;
  assert.equal(player.currentTime, 5.5);
  player.playbackRate = 0.8;
  assert.deepEqual(await schedule(), [[3, 0.8], [3, 0.8], [9.25, 0.8], [9.25, 0.8]]);
  assert.equal([...live].at(-1).buffer.length, left.length - 10.5 * 48000);
  run.shown[0][0].children[0].onclick(); // Original
  player.currentTime = 0;
  now += 0.25; // Still waiting for the seek at 0.8×.
  const second = Promise.withResolvers(), [wav] = run.files;
  const cuts = t.mock.method(wav, "slice", function (from, to) {
    if (from > 44) second.resolve();
    return Blob.prototype.slice.call(this, from, to);
  });
  player.playbackRate = 1.5;
  assert.equal(player.currentTime, 0);
  await second.promise;
  now += 5 / 1.5 + 0.25;
  for (const node of live) { live.delete(node); node.onended(); }
  assert.equal(cuts.mock.callCount(), 2);
  assert.equal(player.currentTime, 5);
  const next = now + 5 / 1.5;
  assert.deepEqual(await schedule(), [[now, 1.5], [now, 1.5], [next, 1.5], [next, 1.5]]);
  assert.equal([...live].at(-1).buffer.length, left.length - 10 * 48000);
});

// What the whole recording gives when the mix runs in one go.
function wantedSamples(pcm, scale, voice) {
  const out = scaledSamples(pcm, scale);
  keepVoice(out, pcm, new Float32Array(Math.ceil(pcm.length / 480)).fill(voice), 480);
  return pcm16(out);
}

// Make every step look slow, so the page gets a turn after each one.
function slowClock(t, onTurn) {
  const now = performance.now, Channel = globalThis.MessageChannel;
  let clock = 0;
  performance.now = () => clock += 10;
  globalThis.MessageChannel = class extends Channel {
    constructor() { super(); onTurn(); }
  };
  const restore = () => {
    performance.now = now;
    globalThis.MessageChannel = Channel;
    delete globalThis.__cleanAudioMock;
  };
  t.after(restore);
  return restore;
}

test("a WAV prepared after changing panels is abandoned and a fresh save still works", async t => {
  const { checkReports } = await import("./reports.mjs");
  const { setHostSave } = await import("../src/tools/controls.js");
  checkReports(t, "clean-audio");
  const saved = [];
  setHostSave(async file => { saved.push(file); return true; });
  t.after(() => setHostSave(undefined));
  const run = job(speechWithHum(3));
  await run.done;
  const save = run.shown[0][2].firstChild.listeners.click[0];
  const pending = save();
  run.ctx.activation = 1;
  await pending;
  assert.deepEqual(saved, []);
  await save();
  assert.equal(saved.length, 1);
  assert.ok((await wavBytes(saved[0])).equals(await wavBytes(run.files[0])));
});

test("the finishing passes give the page turns and write the same WAV as one long pass", async (t) => {
  let turns = 0, mixing = false;
  globalThis.__cleanAudioMock = { scale: 0.5, voice: 0.9, finished: () => (mixing = true) };
  slowClock(t, () => { if (mixing) turns++; });
  const pcm = speechWithHum(12);
  const run = job(pcm);
  await run.done;
  // Thirteen steps of up to a second: two passes of the mix, then loudness.
  assert.ok(turns >= 39, `only ${turns} turns`);
  assert.equal(run.shown.length, 1);
  assert.ok((await wavBytes(run.files[0])).subarray(44).equals(wantedSamples(pcm, 0.5, 0.9)));
});

test("cancelling during the finishing passes stops the work at that turn", async (t) => {
  for (const turn of [2, 14, 27, 39]) {
    let turns = 0, mixing = false;
    globalThis.__cleanAudioMock = { scale: 0.5, voice: 0.9, finished: () => (mixing = true) };
    const restore = slowClock(t, () => { if (mixing && ++turns === turn) run.controller.abort(new DOMException("Stopped", "AbortError")); });
    const run = job(speechWithHum(12));
    await assert.rejects(run.done, { name: "AbortError" });
    restore();
    assert.equal(turns, turn, "it carried on after Cancel");
  }
});

for (const turn of [2, 14, 27, 39]) {
  test(`a job stopped at turn ${turn} of its finishing passes leaves the next file alone`, async (t) => {
    let turns = 0, mixing = 0, next;
    const first = speechWithHum(12), second = speechWithHum(12, 33);
    globalThis.__cleanAudioMock = { scale: 0.5, voice: 0.9, finished: () => mixing++ };
    slowClock(t, () => {
      // Cancel or Start over, then another file straight away.
      if (mixing && ++turns === turn) {
        run.controller.abort(new DOMException("Stopped", "AbortError"));
        next = job(second);
      }
    });
    const run = job(first);
    await assert.rejects(run.done, { name: "AbortError" });
    assert.ok(next, "the job ended before the turn that stops it");
    assert.equal(run.files.length + run.shown.length, 0, "a stopped job made a result");
    await next.done;
    assert.equal(run.files.length + run.shown.length, 0, "a stopped job came back");
    assert.equal(next.shown.length, 1);
    assert.ok((await wavBytes(next.files[0])).subarray(44).equals(wantedSamples(second, 0.5, 0.9)));
  });
}

test("infinite and missing samples in a float file count as silence, not the end of the voice", async (t) => {
  globalThis.__cleanAudioMock = { scale: 0.5, voice: 0.9 };
  t.after(() => delete globalThis.__cleanAudioMock);
  const pcm = speechWithHum(2), quiet = pcm.slice();
  for (const [at, value] of [[5000, Infinity], [20000, -Infinity], [30001, NaN]]) {
    pcm[at] = value;
    quiet[at] = 0;
  }
  const damaged = job(pcm);
  await damaged.done;
  const silenced = job(quiet);
  await silenced.done;
  const got = await wavBytes(damaged.files[0]), wanted = await wavBytes(silenced.files[0]);
  // The hum measure skips a bad sample instead of counting it as zero, so allow one step of 16 bits.
  let most = 0;
  for (let i = 44; i < wanted.length; i += 2) most = Math.max(most, Math.abs(got.readInt16LE(i) - wanted.readInt16LE(i)));
  assert.ok(most <= 1, `samples differ by up to ${most}`);
  assert.ok(wanted.subarray(-96000).some(v => v), "speech must follow the damage");
});

for (const tool of ["clean-audio", "remove-music"]) {
  test(`${tool} replays from zero while the audio device is still suspending at the end`, async t => {
    const before = globalThis.AudioContext, decoder = globalThis.OfflineAudioContext;
    t.after(() => { globalThis.AudioContext = before; globalThis.OfflineAudioContext = decoder; });
    let audio;
    const starts = [];
    globalThis.AudioContext = class {
      constructor() { audio = this; }
      state = "running";
      currentTime = 0;
      // The state still reads "running" until the queued suspend completes.
      async suspend() { await Promise.resolve(); this.state = "suspended"; }
      async resume() { await Promise.resolve(); this.state = "running"; }
      async close() { this.state = "closed"; }
      createGain() { return { gain: { setValueAtTime() {}, setTargetAtTime() {} }, connect() {} }; }
      createChannelSplitter() { return { connect() {} }; }
      createBuffer(channels, length, rate) { return { duration: length / rate, copyToChannel() {} }; }
      createBufferSource() {
        return {
          connect() {}, disconnect() {}, stop() {},
          start(when, offset) { this.offset = offset; starts.push(this); },
        };
      }
    };

    let player;
    if (tool === "clean-audio") {
      const { checkReports } = await import("./reports.mjs");
      checkReports(t, tool);
      const run = job(speechWithHum(2));
      run.ctx.cleanup = fn => t.after(fn);
      await run.done;
      player = run.shown[0][1].children.find(node => node.tagName === "AUDIO");
      player.error = { code: 4 };
      player.dispatch("error"); // Host blocks blob media.
    } else {
      const { createThreeBusPlayer } = await import("../src/tools/remove-music.js");
      const voice = Float32Array.from({ length: 88200 }, (_, i) => 0.3 * Math.sin(i / 28));
      const music = voice.map((_, i) => 0.1 * Math.cos(i / 12));
      const mix = voice.map((v, i) => v + music[i]);
      player = new FakeNode("audio");
      createThreeBusPlayer({ cleanup: fn => t.after(fn) }, player, {
        voiceL: voice, voiceR: voice, musicL: music, musicR: music, origL: mix, origR: mix,
      });
    }

    await player.play();
    audio.currentTime = player.duration;
    starts.splice(0)[0].onended();
    player.currentTime = 0.5;
    await player.play();
    assert.equal(audio.state, "running");
    assert.deepEqual(starts.map(s => s.offset), tool === "clean-audio" ? [0.5] : [0.5, 0.5, 0.5]);
    player.pause();
    starts.length = 0;
    const pending = player.play();
    player.pause();
    await pending;
    assert.equal(player.paused, true);
    assert.equal(starts.length, 0);
    assert.equal(audio.state, "suspended");
    const events = [];
    for (const type of ["play", "playing", "ended"]) player.addEventListener(type, () => events.push(type));
    const resume = player.play();
    player.currentTime = player.duration;
    await resume;
    assert.ok(player.paused && player.ended);
    assert.equal(starts.length, 0);
    assert.deepEqual(events, ["ended"]);
    await player.play();
    for (const timing of ["after suspend", "before suspend", "inside ended"]) {
      let replay;
      if (timing === "inside ended") player.addEventListener("ended", () => { replay = player.play(); });
      audio.currentTime += player.duration;
      const [source] = starts.splice(0);
      source.onended();
      if (timing === "after suspend") {
        await Promise.resolve();
        assert.equal(audio.state, "suspended");
        assert.equal(player.ended, true);
        assert.equal(player.currentTime, player.duration);
      }
      await (timing === "inside ended" ? replay : player.play());
      assert.equal(audio.state, "running", timing);
      assert.equal(player.ended, false);
      assert.equal(player.paused, false);
      assert.deepEqual(starts.map(s => s.offset), tool === "clean-audio" ? [0] : [0, 0, 0]);
      audio.currentTime += 0.25;
      assert.equal(player.currentTime, 0.25);
    }
  });
}

// Drive both panels on the stand-in page with distinct tracks and a marked
// pause. Mock inference and decoding, then reopen both actual WAV exports.
test("Music only playback still hands the full voice to cleanup and the clean WAV to Transcribe", async t => {
  const { checkReports } = await import("./reports.mjs");
  const { runRemoveMusic } = await import("../src/tools/remove-music.js");
  const { encodeStereoWav, parsePcmWavBuffer, decodePcmWavToStereo44k } = await import("../src/tools/remove-music/core.js");
  checkReports(t, "remove-music");
  const oldWorker = globalThis.Worker, oldDecoder = globalThis.OfflineAudioContext;
  t.after(() => {
    globalThis.Worker = oldWorker;
    globalThis.OfflineAudioContext = oldDecoder;
    delete globalThis.__cleanAudioMock;
  });
  const voice = Float32Array.from({ length: 44100 }, (_, i) =>
    i < 4410 || i >= 35280 ? 0.4 * Math.sin(i / 15) : 0);
  const music = voice.map((_, i) => 0.1 * Math.cos(i / 4));
  const mix = voice.map((v, i) => v + music[i]);
  const input = new File([encodeStereoWav(mix, mix)], "fictional-mix.wav", { type: "audio/wav" });
  const result = { voiceL: voice, voiceR: voice, musicL: music, musicR: music,
    metrics: { voicePeak: 0.4, lowVoiceWarning: false } };
  globalThis.Worker = class {
    postMessage({ id }) { this.onmessage({ data: { type: "done", id, result } }); }
    terminate() {}
  };
  const opened = [], dispose = [];
  let shown;
  const ctx = {
    signal: new AbortController().signal, tool: { id: "remove-music" },
    status() {}, url: () => "blob:preview", cleanup: fn => dispose.push(fn),
    show: (...nodes) => { shown = nodes; }, openLocal: (id, file) => opened.push({ id, file }),
  };
  await runRemoveMusic(ctx, [input]);
  const [tabs, deck, , more] = shown;
  tabs.children[2].onclick();
  const row = more.children[1].children.find(node => node.className === "tx-next");
  assert.deepEqual(row.children.map(node => node.textContent), ["Clean up voice", "Transcribe", "Identify speakers"]);
  const notice = deck.children[1].children.find(node => node.className === "note");
  const unavailable = t.mock.method(File.prototype, "slice", () => { throw new DOMException("Unavailable", "NotReadableError"); });
  await row.children[0].onclick();
  unavailable.mock.restore();
  assert.equal(opened.length, 0);
  assert.match(notice.textContent, /Try again/);
  for (const button of row.children) await button.onclick();
  assert.equal(notice.textContent, "");
  assert.deepEqual(opened.map(item => item.id), ["clean-audio", "transcribe", "identify-speakers"]);
  for (const { file } of opened) {
    assert.equal(file.name, "fictional-mix-voice.wav");
    assert.equal(file.type, "audio/wav");
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), encodeStereoWav(voice, voice));
  }
  const late = row.children[0].onclick();
  dispose.splice(0).forEach(fn => fn());
  await late;
  await row.children[0].onclick();
  assert.equal(opened.length, 3, "retired mix cannot reopen a tool");

  globalThis.__cleanAudioMock = { scale: 0.5, voice: 0 };
  globalThis.OfflineAudioContext = class {
    async decodeAudioData(bytes) {
      const { mixL, mixR } = decodePcmWavToStereo44k(bytes, parsePcmWavBuffer(bytes), { targetRate: 48000 });
      return { numberOfChannels: 2, length: mixL.length, getChannelData: i => i ? mixR : mixL };
    }
  };
  ctx.tool = { id: "clean-audio" };
  await soundTool(ctx, opened[0].file);
  const transcribe = shown[3].children[1];
  const stale = transcribe.onclick();
  ctx.activation = 1;
  await stale;
  assert.equal(opened.length, 3, "switching away cancels a pending handoff");
  await Promise.all([transcribe.onclick(), transcribe.onclick()]);
  assert.equal(opened.length, 4);
  const { id, file } = opened[3];
  assert.equal(id, "transcribe");
  assert.equal(file.name, "fictional-mix-voice-clean.wav");
  const bytes = await file.arrayBuffer(), wav = parsePcmWavBuffer(bytes);
  assert.deepEqual([wav.sampleRate, wav.channels, wav.frames], [48000, 1, 48000]);
  const samples = new Int16Array(bytes, 44);
  assert.ok(samples.slice(0, 4800).some(s => Math.abs(s) > 4000));
  assert.ok(samples.slice(5000, 38000).every(s => !s), "the silence keeps its place");
  assert.ok(samples.slice(38400).some(s => Math.abs(s) > 4000), "the last phrase survives");
  dispose.splice(0).forEach(fn => fn());

  ctx.tool = { id: "remove-music" };
  result.voiceL = result.voiceR = new Float32Array(44100);
  result.metrics = { voicePeak: 0, lowVoiceWarning: true };
  await runRemoveMusic(ctx, [input]);
  assert.equal(shown.length, 3, "a silent voice offers no other tool, so there is no More options");
  dispose.splice(0).forEach(fn => fn());
  result.voiceR = voice.subarray(1);
  await assert.rejects(runRemoveMusic(ctx, [input]), /incomplete/);
});

test("cancelling Clean Up Audio during a failed decode prevents an extra read and AAC retry", async t => {
  const controller = new AbortController();
  const previous = globalThis.OfflineAudioContext;
  t.after(() => { globalThis.OfflineAudioContext = previous; });
  let reads = 0, decodes = 0;
  globalThis.OfflineAudioContext = class {
    async decodeAudioData() {
      decodes++;
      controller.abort();
      throw new DOMException("Unreadable container", "EncodingError");
    }
  };
  const file = new File([cameraClip], "clip.mov");
  t.mock.method(file, "arrayBuffer", () => {
    reads++;
    return Blob.prototype.arrayBuffer.call(file);
  });
  const ctx = { tool: { id: "clean-audio" }, signal: controller.signal, status() {} };
  const error = await soundTool(ctx, file).catch(e => e);
  assert.equal(reads, 1);
  assert.equal(decodes, 1);
  assert.equal(error, controller.signal.reason);
});

test("leaving during Shorten pauses keeps the previous recording selected and allows a retry", async () => {
  const pcm = speechWithHum(4);
  pcm.fill(0, 48000, 3 * 48000);
  const run = job(pcm);
  const interrupts = [];
  run.ctx.onInterrupt = fn => interrupts.push(fn);
  await run.done;
  const [tabs, , , next] = run.shown[0];
  const edit = next.children[0];
  const pending = edit.onclick();
  run.ctx.activation = 1;
  interrupts.forEach(fn => fn());
  await pending;
  assert.equal(edit.textContent, "Shorten pauses");
  assert.equal(tabs.children.length, 2);
  await edit.onclick();
  assert.equal(tabs.children[2].ariaPressed, "true");
});

// Talk with a pause long enough to shorten.
function talkWithPause() {
  const pcm = speechWithHum(4);
  return pcm.fill(0, 48000, 3 * 48000);
}

test("choosing another version releases Transcribe at once and drops the first handoff, and Original does neither", async () => {
  const opened = [], run = job(talkWithPause());
  run.ctx.openLocal = (id, file) => opened.push(file.name);
  await run.done;
  const [tabs, , , next] = run.shown[0], [edit, send] = next.children;
  let pending = send.onclick();
  assert.equal(send.disabled, true);
  tabs.children[0].onclick();
  await pending;
  assert.deepEqual(opened, ["fictional-porch-clean.wav"], "the clean one goes, whatever is playing");
  await edit.onclick();
  pending = send.onclick();
  assert.equal(send.disabled, true);
  tabs.children[1].onclick();
  assert.equal(send.disabled, false);
  tabs.children[2].onclick();
  await pending;
  assert.equal(opened.length, 1);
  await send.onclick();
  assert.deepEqual(opened.slice(1), ["fictional-porch-shortened.wav"]);
});

test("Save keeps the clean or the shortened recording while Original plays, and a changed choice cancels it", async t => {
  const { checkReports } = await import("./reports.mjs");
  const { setHostSave } = await import("../src/tools/controls.js");
  checkReports(t, "clean-audio");
  const saved = [];
  setHostSave(async file => { saved.push(file); return true; });
  t.after(() => setHostSave(undefined));
  const run = job(talkWithPause());
  await run.done;
  const [tabs, , keys, next] = run.shown[0], [original, cleaned] = tabs.children;
  const key = keys.firstChild, save = key.listeners.click[0], label = () => key.firstChild.textContent;
  await original.onclick();
  assert.equal(original.ariaPressed, "true");
  assert.equal(label(), "Save clean WAV");
  await save();
  assert.ok((await wavBytes(saved[0])).equals(await wavBytes(run.files[0])), "the file is the cleaned one");
  await next.children[0].onclick();
  await original.onclick();
  assert.equal(label(), "Save shortened WAV");
  await save();
  assert.ok(saved[1].size < saved[0].size);
  assert.equal(saved[1].name, "fictional-porch-shortened.wav");
  const pending = save();
  cleaned.onclick();
  tabs.children[2].onclick();
  await pending;
  assert.equal(saved.length, 2);
  await save();
  assert.equal(saved.length, 3);
});
