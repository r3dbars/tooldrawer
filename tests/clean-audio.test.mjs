// Unit tests for Clean Audio fixes in src/tools/sound.js:
// 1. Pre-read 200 MB file size guard and iPhone/Safari .mov/.mp4 AAC ADTS fallback.
// 2. Equal-loudness A/B gain matching across voiced speech frames with safe peak ceiling.
// 3. seekTo() readyState race fix, superseded Blob URL revocation, and result note syncing.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise-clean-audio" };
    if (specifier === "./verified-import.js") return { shortCircuit: true, url: "mock:verified-import-clean-audio" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:verified-import-clean-audio") {
      return {
        shortCircuit: true,
        format: "module",
        source: "export const deliveredImport = (model) => import(model.npm); export function forgetImport() {}",
      };
    }
    if (url === "mock:rnnoise-clean-audio") {
      return {
        shortCircuit: true,
        format: "module",
        source: `export const Rnnoise = { load: async () => ({
          frameSize: 480,
          createDenoiseState() {
            let held = new Float32Array(480), delayed = new Float32Array(480);
            return {
              processFrame(frame) {
                const mode = globalThis.__cleanAudioMock ?? { scale: 0.5, voice: 0.9 };
                const next = Float32Array.from(frame, (v) => v * mode.scale);
                frame.set(delayed);
                delayed = held;
                held = next;
                return mode.voice;
              },
              destroy() {},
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
      style: {},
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

const cameraClip = readFileSync(new URL("./fixtures/camera-clip.mov", import.meta.url));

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

test("mono falls back to mp4AudioToAdts on .mov/.mp4 decode failure without eager buffer doubling", async () => {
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

test("Clean Audio applies equal-loudness gain, fixes seekTo readyState race, revokes old URL, and syncs result note", async (t) => {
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
  const [compare, deck, , more] = shown;
  const [beforeBtn, afterBtn] = compare.children;
  const player = deck.children.find((c) => c.tagName === "AUDIO");
  const resultNote = deck.children.find((c) => c.tagName === "SPAN");
  const [editBtn] = more.children[1].children;

  // Simulate already-loaded mono clean preview paused at 1.75 s (readyState = 4).
  player.readyState = 4;
  player.currentTime = 1.75;
  player.paused = true;

  // Switching to Original builds comparison, revokes old clean.src, attaches
  // onloadedmetadata BEFORE swapping src, and applies equal-loudness gain.
  await beforeBtn.onclick();
  assert.equal(revoked.includes("blob:url-1"), true, "superseded mono clean blob URL is revoked");
  const swap = player.srcEvents.at(-1);
  assert.equal(swap.src, "blob:url-2");
  assert.equal(swap.hasMetadataHandler, true, "onloadedmetadata attached before swapping src");
  // Simulate async reload resetting currentTime to 0, then loadedmetadata firing.
  player.currentTime = 0;
  player.onloadedmetadata();
  assert.equal(player.currentTime, 1.75, "seek position restored after metadata loads");

  // Equal-loudness gain: clean is ~0.6 of original (0.5 + 0.1 keepVoice), not raw 1.0.
  assert.equal(gains[0].gain.value, 0);
  assert.ok(gains[1].gain.value > 0.5 && gains[1].gain.value < 0.7, `expected matched gain ~0.6, got ${gains[1].gain.value}`);

  // Shorten pauses shows "X.X s saved", then clears it on Cleaned/Original and restores on Shortened.
  await editBtn.onclick();
  assert.match(resultNote.textContent, /\d+\.\d s saved/);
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
  const [silentCompare, silentDeck, , silentMore] = shown;
  const [silentOrigBtn, silentCleanBtn] = silentCompare.children;
  const silentNote = silentDeck.children.find((c) => c.tagName === "SPAN");
  const [silentEditBtn] = silentMore.children[1].children;

  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  silentOrigBtn.onclick();
  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  silentCleanBtn.onclick();
  assert.match(silentNote.textContent, /cleaned track sounds silent/);
  await silentEditBtn.onclick();
  assert.match(silentNote.textContent, /cleaned track sounds silent/, "silent warning is preserved when no long pauses found");
  assert.match(silentNote.textContent, /No long pauses found/);
});
