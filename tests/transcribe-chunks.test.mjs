import test from "node:test";
import assert from "node:assert/strict";
import { speechCuts, firstCut } from "../src/tools/transcribe-chunks.js";
import { helperCount } from "../src/tools/engine.js";
import { infer, joinWindow } from "../src/tools/inference.js";

const rate = 16000;
test("transcription keeps short clips whole and avoids tiny tails", () => {
  const cuts = n => speechCuts(new Float32Array(n), rate);
  assert.deepEqual(cuts(25 * rate), [0, 25 * rate]);
  assert.deepEqual(cuts(25 * rate + 1), [0, 23 * rate + 1, 25 * rate + 1]);
  assert.deepEqual(cuts(60 * rate), [0, 25 * rate, 50 * rate, 60 * rate]);
});
test("transcription follows pauses and measures later cuts from the previous boundary", () => {
  const pcm = new Float32Array(54 * rate).fill(.5);
  for (const s of [22, 44]) pcm.fill(0, s * rate - 1280, s * rate + 1280);
  assert.deepEqual(speechCuts(pcm, rate), [0, 22 * rate, 44 * rate, pcm.length]);
});

test("a long opening chunk previews up to its quietest point between 4 and 8 seconds", () => {
  const pcm = new Float32Array(30 * rate).fill(.5);
  pcm.fill(0, 6.5 * rate - 2400, 6.5 * rate + 2400);
  assert.equal(firstCut(pcm, rate, 25 * rate), 6.5 * rate);
  // Without a pause the preview takes the full 8 seconds.
  assert.equal(firstCut(new Float32Array(30 * rate).fill(.5), rate, 25 * rate), 8 * rate);
  // Short openings and empty clips have no preview.
  assert.equal(firstCut(pcm, rate, 12 * rate - 1), 0);
  assert.equal(firstCut(new Float32Array(0), rate, undefined), 0);
});

test("helper workers only run on desktop-class devices and leave a core free", () => {
  const desk = { userAgent: "Mozilla/5.0 (Macintosh)", maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(helperCount(5, desk), 2);
  assert.equal(helperCount(1, desk), 1);
  assert.equal(helperCount(0, desk), 0);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: 4 }), 1);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: 2 }), 0);
  assert.equal(helperCount(5, { ...desk, hardwareConcurrency: undefined }), 0);
  assert.equal(helperCount(5, { ...desk, deviceMemory: undefined }), 2);
  assert.equal(helperCount(5, { ...desk, deviceMemory: 4 }), 0);
  assert.equal(helperCount(5, { ...desk, maxTouchPoints: 5 }), 0);
  assert.equal(helperCount(5, { ...desk, userAgent: "Mozilla/5.0 (Linux; Android 14)" }), 0);
});

test("speech windows split across workers join exactly as one worker would", async t => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const restore = { url: URL.createObjectURL, revoke: URL.revokeObjectURL, worker: globalThis.Worker };
  t.after(() => {
    if (nav) Object.defineProperty(globalThis, "navigator", nav); else delete globalThis.navigator;
    Object.assign(URL, { createObjectURL: restore.url, revokeObjectURL: restore.revoke });
    globalThis.Worker = restore.worker;
  });
  Object.defineProperty(globalThis, "navigator", { configurable: true,
    value: { userAgent: "Mozilla/5.0", maxTouchPoints: 0, hardwareConcurrency: 8, deviceMemory: 16 } });
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  // Words every 0.7 s on a global clock, with a window-specific word at each
  // edge, so overlapping windows must be spliced on shared words.
  const heard = (first, samples) => {
    const words = [];
    const from = first / rate, to = (first + samples) / rate;
    words.push({ start: from + 0.01, end: from + 0.2, text: "edge" + first });
    for (let s = Math.ceil(from / 0.7) * 0.7; s < to - 0.5; s += 0.7) words.push({ start: s, end: s + 0.3, text: "w" + Math.round(s * 10) });
    words.push({ start: to - 0.3, end: to - 0.1, text: "tail" + first });
    return words;
  };
  let spawned = 0;
  const sent = [];
  globalThis.Worker = class {
    constructor() { this.id = spawned++; }
    postMessage(data, transfer) {
      sent.push({ worker: this.id, first: data.first, cached: data.cached, length: data.input.length,
        transferred: transfer?.[0] === data.input.buffer });
      setTimeout(() => {
        // The second helper misses the cache and hands its window back.
        if (this.id === 2) return this.onmessage({ data: { error: "Skipped uncached model download" } });
        this.onmessage({ data: { status: "Listening for words…", window: true } });
        setTimeout(() => this.onmessage({ data: { result: heard(data.first, data.input.length) } }),
          (this.id + 1) * 3 + (data.first % 7));
      }, 1);
    }
    terminate() { this.dead = true; }
  };
  const pcm = new Float32Array(200 * rate);
  const fractions = [];
  const ctx = { signal: new AbortController().signal, status: (_, f) => fractions.push(f) };
  const words = await infer(ctx, "speech", pcm);

  const expected = [];
  for (let i = 0; i < pcm.length; i += 24 * rate) {
    const first = Math.max(0, i - 32000);
    joinWindow(expected, heard(first, Math.min(pcm.length, i + 26 * rate) - first), i / rate);
  }
  assert.deepEqual(words, expected);
  assert.equal(spawned, 3);
  assert.ok(sent.some(m => m.worker === 1), "a helper took a window");
  assert.equal(new Set(sent.filter(m => m.worker !== 2).map(m => m.first)).size, 9, "every window ran once");
  assert.ok(sent.every(m => m.transferred && m.cached === (m.worker !== 0)));
  assert.equal(pcm.length, 200 * rate, "the caller keeps its audio");
  assert.deepEqual(fractions, [...fractions].sort((a, b) => a - b), "progress never moves backwards");
});
