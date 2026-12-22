// Long recordings are decoded a block ahead of the denoiser. The samples must
// match a run that decodes and cleans in turn, and Cancel must end both.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "mediabunny") return { shortCircuit: true, url: "mock:decoder" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url !== "mock:decoder") return nextLoad(url, context);
    return { shortCircuit: true, format: "module", source: `
      const source = () => globalThis.__recording;
      export const ALL_FORMATS = [];
      export class BlobSource {}
      export class EncodedPacketSink {}
      export class Input {
        async getPrimaryAudioTrack() {
          return { computeDuration: async () => source().pcm.length / 48000, getFirstTimestamp: async () => 0,
            getCodec: async () => "pcm-s16", canDecode: async () => true };
        }
        dispose() { source().disposed = true; }
      }
      export class AudioBufferSink {
        async *buffers() {
          const { pcm, packet, log } = source();
          try {
            for (let at = 0; at < pcm.length; at += packet) {
              if (source().disposed) throw new Error("Input disposed");
              if (at >= source().failAt) throw new Error("Broken packet");
              await new Promise(resolve => setImmediate(resolve));
              const samples = pcm.slice(at, at + packet);
              log.push(["decoded", (at + samples.length) / 48000]);
              yield { timestamp: at / 48000, buffer: { numberOfChannels: 1, length: samples.length, sampleRate: 48000, getChannelData: () => samples } };
            }
          } finally { source().closed = true; }
        }
      }` };
  },
});
const { longClean } = await import("../src/tools/long-clean.js");
const { keepVoice } = await import("../src/tools/voice-mix.js");

// RNNoise's two frames of delay, with a gain in place of the model.
function model(log) {
  let states = 0;
  return {
    get states() { return states; },
    frameSize: 480,
    createDenoiseState() {
      states++;
      const held = [new Float32Array(480), new Float32Array(480)];
      let frames = 0, broken = false;
      return {
        processFrame(frame) {
          // Like the real model, never recover from a sample that is not finite.
          broken ||= !frame.every(Number.isFinite);
          if (broken) return frame.fill(NaN), NaN;
          held.push(frame.map(v => v * 0.5));
          frame.set(held.shift());
          if (++frames % 100 === 0) log.push(["cleaned", frames / 100]);
          return 0.9;
        },
        destroy() { states--; },
      };
    },
  };
}
const recording = seconds => Float32Array.from({ length: Math.round(48000 * seconds) }, (_, i) =>
  0.3 * Math.sin(i / 19) * Math.sin(i / 5000) + 0.1 * Math.sin(2 * Math.PI * 60 * i / 48000));
const nextTask = () => new Promise(resolve => setImmediate(resolve));

function start(pcm, extra = {}) {
  const log = [], controller = new AbortController(), source = globalThis.__recording = { pcm, packet: 4096, log, failAt: Infinity, ...extra };
  const denoiser = model(log), progress = [];
  const ctx = { signal: controller.signal, status(_, fraction) { controller.signal.throwIfAborted(); progress.push(fraction); } };
  const done = longClean(ctx, new File([new Uint8Array(8)], "fictional-lecture.wav"), denoiser, 7200, nextTask, null, () => 1);
  return { log, controller, source, denoiser, progress, done };
}
const samples = async file => Buffer.from(await file.slice(44).arrayBuffer());
const pcm16 = list => Buffer.from(Int16Array.from(list, v => Math.round(Math.max(-1, Math.min(1, v)) * 32767)).buffer);

test("decoding ahead never writes over the block being cleaned", async () => {
  // Three full 20-second blocks and a short last one.
  const pcm = recording(67.3);
  const run = start(pcm);
  const { clean, original, silent } = await run.done;
  assert.ok((await samples(original.file)).equals(pcm16(pcm)), "Original is the recording");
  assert.equal(silent, false);

  // The same blocks in turn: each is held back by the model's delay, and the mix carries over.
  const wanted = Float32Array.from(pcm, v => Math.fround(Math.fround(Math.fround(v * 32768) * 0.5) / 32768));
  const ends = [20, 40, 60, 67.3].map(s => Math.round(48000 * s) - (s === 67.3 ? 0 : 960));
  const state = {};
  ends.forEach((end, i) => {
    const from = ends[i - 1] ?? 0;
    keepVoice(wanted.subarray(from, end), pcm.subarray(from, end), new Float32Array(Math.ceil((end - from) / 480)).fill(0.9), 480, state);
  });
  assert.ok((await samples(clean.file)).equals(pcm16(wanted)), "Cleaned matches blocks cleaned in turn");
  assert.equal(run.denoiser.states, 0);
  assert.ok(run.source.closed && run.source.disposed);
});

test("the next block decodes while this one is cleaned, and never more than one", async (t) => {
  // The stand-in model is quick. Give the decoder a turn after every frame, as a slow phone would.
  const now = performance.now;
  let clock = 0;
  performance.now = () => clock += 10;
  t.after(() => (performance.now = now));
  const run = start(recording(100));
  await run.done;
  let cleaned = 0, overlapped = 0;
  for (const [kind, seconds] of run.log) {
    if (kind === "cleaned") { cleaned = seconds; continue; }
    if (cleaned % 20 !== 0) overlapped++;
    const block = Math.floor(cleaned / 20) * 20;
    assert.ok(seconds <= block + 40.1, `${seconds} s decoded with ${cleaned} s cleaned`);
  }
  assert.ok(overlapped > 50, `only ${overlapped} packets decoded during cleaning`);
});

test("Cancel during a long recording stops decoding and cleaning", async () => {
  const run = start(recording(100));
  const status = run.progress.push.bind(run.progress);
  run.progress.push = fraction => {
    if (fraction > 0.3) run.controller.abort(new DOMException("Stopped", "AbortError"));
    return status(fraction);
  };
  await assert.rejects(run.done, { name: "AbortError" });
  const entries = run.log.length;
  assert.equal(run.denoiser.states, 0, "the model state is freed");
  assert.ok(run.source.disposed);
  for (let i = 0; i < 20; i++) await nextTask();
  assert.ok(run.source.closed, "the decoder is closed");
  assert.ok(run.log.length - entries <= 1, "decoding carried on after Cancel");
});

test("a packet that fails ahead of time still fails the job, once its block is due", async () => {
  const rejections = [], record = error => rejections.push(error);
  process.on("unhandledRejection", record);
  try {
    const run = start(recording(70), { failAt: 48000 * 45 });
    await assert.rejects(run.done, /Broken packet/);
    assert.equal(run.denoiser.states, 0);
    // The person can also stop while that failure waits for its turn.
    const stopped = start(recording(70), { failAt: 48000 * 25 });
    stopped.progress.push = () => stopped.source.closed && stopped.controller.abort(new DOMException("Stopped", "AbortError"));
    await assert.rejects(stopped.done, /Stopped|Broken packet/);
    for (let i = 0; i < 20; i++) await nextTask();
    assert.deepEqual(rejections, []);
  } finally {
    process.off("unhandledRejection", record);
  }
});

test("infinite and missing samples in a float file count as silence, not the end of the voice", async () => {
  const pcm = recording(45), quiet = pcm.slice();
  for (const [at, value] of [[5000, Infinity], [48000 * 20 + 7, -Infinity], [48000 * 21, NaN]]) {
    pcm[at] = value;
    quiet[at] = 0;
  }
  const got = await samples((await start(pcm).done).clean.file), wanted = await samples((await start(quiet).done).clean.file);
  // The hum measure skips a bad sample instead of counting it as zero, so allow one step of 16 bits.
  let most = 0;
  for (let i = 0; i < wanted.length; i += 2) most = Math.max(most, Math.abs(got.readInt16LE(i) - wanted.readInt16LE(i)));
  assert.ok(most <= 1, `samples differ by up to ${most}`);
});
