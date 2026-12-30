// Long recordings are decoded and cleaned 20 seconds at a time. The parts must
// join without a lost or changed sample, and Cancel must end both.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { pcm16, scaledSamples, syntheticRecording } from "./clean-audio-fixtures.mjs";
import { wavHeader } from "../src/tools/encode-wav.js";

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
            getNumberOfChannels: async () => source().right ? 2 : 1, getCodec: async () => "pcm-s16", canDecode: async () => true };
        }
        dispose() { source().disposed = true; }
      }
      export class AudioBufferSink {
        async *buffers() {
          const { pcm, right, packet, log } = source();
          try {
            for (let at = 0; at < pcm.length; at += packet) {
              if (source().disposed) throw new Error("Input disposed");
              if (at >= source().failAt) throw new Error("Broken packet");
              await new Promise(resolve => setImmediate(resolve));
              const channels = (right ? [pcm, right] : [pcm]).map(samples => samples.slice(at, at + packet));
              const length = channels[0].length;
              log.push(["decoded", (at + length) / 48000]);
              yield { timestamp: at / 48000, buffer: { numberOfChannels: channels.length, length, sampleRate: 48000, getChannelData: c => channels[c] } };
            }
          } finally { source().closed = true; }
        }
      }` };
  },
});
const { longClean } = await import("../src/tools/long-clean.js");
const { keepVoice } = await import("../src/tools/voice-mix.js");
const { MAX_FILE_MB } = await import("../src/tools/limits.js");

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
const signal = syntheticRecording(i =>
  0.3 * Math.sin(i / 19) * Math.sin(i / 5000) + 0.1 * Math.sin(2 * Math.PI * 60 * i / 48000));
const recording = seconds => signal(Math.round(48000 * seconds));
// Somebody else, for the other side.
const guest = syntheticRecording(i => 0.2 * Math.sin(i / 31) * Math.cos(i / 7000));
const nextTask = () => new Promise(resolve => setImmediate(resolve));

function start(pcm, extra = {}) {
  const log = [], controller = new AbortController(), source = globalThis.__recording = { pcm, packet: 4096, log, failAt: Infinity, ...extra };
  const denoiser = model(log), progress = [];
  const ctx = { signal: controller.signal, status(_, fraction) { controller.signal.throwIfAborted(); progress.push(fraction); } };
  const file = extra.file ?? new File([new Uint8Array(8)], "fictional-lecture.wav");
  const done = longClean(ctx, file, denoiser, 7200, nextTask, null, () => 1, extra.decoded);
  return { log, controller, source, denoiser, progress, done };
}
const both = (left, right) => Float32Array.from({ length: left.length * 2 }, (_, i) => (i % 2 ? right : left)[i >> 1]);
const sideOf = (bytes, c) => {
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  return Buffer.from(Int16Array.from({ length: pcm.length / 2 }, (_, i) => pcm[2 * i + c]).buffer);
};
const samples = async file => Buffer.from(await file.slice(44).arrayBuffer());

test("streaming checks WAV length past large metadata without loading the entire file", async () => {
  const pcm = recording(3);
  const wav = new Uint8Array(wavHeader(pcm.length * 2, 48000));
  const junk = new Uint8Array(128 * 1024 + 8);
  junk.set(new TextEncoder().encode("JUNK"));
  new DataView(junk.buffer).setUint32(4, junk.length - 8, true);
  new DataView(wav.buffer).setUint32(4, 36 + junk.length + pcm.length * 2, true);
  for (const missing of [2, 0]) {
    const data = new Uint8Array(pcm.length * 2 - missing);
    const file = new File([wav.slice(0, 36), junk, wav.slice(36), data], "session.wav");
    let read = 0;
    file.arrayBuffer = () => assert.fail("read the whole recording");
    file.slice = (...args) => {
      const part = Blob.prototype.slice.apply(file, args);
      read += part.size;
      return part;
    };
    const run = start(pcm, { file });
    if (missing) {
      await assert.rejects(run.done, { name: "EncodingError", message: /WAV file is incomplete/ });
      assert.equal(run.log.length, 0);
    } else {
      assert.ok(!(await run.done).silent);
    }
    assert.ok(read > 0 && read <= 128 * 1024);
    assert.equal(run.denoiser.states, 0);
  }
});

test("an empty stream requires another recording, not a run over the same unreadable bytes", async () => {
  const run = start(new Float32Array());
  await assert.rejects(run.done, { code: "unsupported_format", message: /No readable audio/ });
  assert.ok(run.source.disposed);
  assert.equal(run.denoiser.states, 0);
});

test("streamed cleanup rescues only mic pairs that cancel for the entire recording", async () => {
  const pcm = recording(22.3);
  pcm.fill(0, 0, 8192);
  pcm.fill(0, 86016, 98304);
  const right = pcm.map(v => -v);
  const inverse = await start(pcm, { right }).done;
  const mono = await start(pcm).done;
  for (const key of ["original", "clean"]) {
    assert.ok((await samples(inverse[key].file)).equals(await samples(mono[key].file)), key);
  }
  right[right.length - 1] = 0.8;
  const distinct = await start(pcm, { right }).done;
  assert.ok((await samples(distinct.original.file)).equals(pcm16(both(pcm, right))), "one different sample makes it stereo");
  const normal = start(pcm, { right: pcm.map(v => v / 2) });
  await normal.done;
  const extra = normal.log.filter(([phase]) => phase === "decoded").length - Math.ceil(pcm.length / normal.source.packet);
  assert.ok(extra > 0 && extra <= 5, "ordinary stereo is read again only up to its first words, not " + extra + " packets");
});

test("stereo stays stereo: each side at full strength, in its own place and on the same clock", async () => {
  const left = recording(67.3), right = guest(left.length), hiss = left.map((_, i) => 0.001 * Math.sin(i * i));
  const alone = async pcm => samples((await start(pcm).done).clean.file);
  for (const [name, l, r] of [["two people", left, right], ["voice on the left", left, hiss], ["voice on the right", hiss, left]]) {
    const run = start(l, { right: r }), { clean, original } = await run.done;
    const header = Buffer.from(await clean.file.slice(0, 44).arrayBuffer());
    assert.deepEqual([header.readUInt16LE(22), header.readUInt32LE(28), header.readUInt16LE(32)], [2, 192000, 4], name);
    assert.equal(clean.seconds, left.length / 48000);
    assert.ok((await samples(original.file)).equals(pcm16(both(l, r))), name + ": Original is the recording");
    // Each side comes out exactly as it does when it is cleaned as a recording of its own.
    const out = await samples(clean.file);
    for (const [c, side] of [l, r].entries()) assert.ok(sideOf(out, c).equals(await alone(side)), `${name}: side ${c}`);
    assert.equal(run.denoiser.states, 0);
    assert.ok(run.source.closed && run.source.disposed);
    assert.ok(run.progress.every((v, i) => !i || v >= run.progress[i - 1]), "progress never steps back");
  }
});

test("the same sound on both sides is cleaned once, and a second side that starts late lines up", async () => {
  // One after the other: the decoder here plays the recording started last, and ends it for both.
  const left = recording(50), once = start(left), one = await once.done;
  const twice = start(left, { right: left.slice() }), two = await twice.done;
  assert.ok((await samples(two.clean.file)).equals(await samples(one.clean.file)));
  assert.equal(two.clean.channels, 1);
  const cleaned = log => log.filter(([phase]) => phase === "cleaned").length;
  assert.equal(cleaned(twice.log), cleaned(once.log), "no second pass through the model");

  // The guest's microphone opens in the third block.
  const right = left.slice();
  right.set(guest(48000 * 5), 48000 * 42);
  const late = await start(left, { right }).done;
  assert.ok((await samples(late.original.file)).equals(pcm16(both(left, right))));
  const out = await samples(late.clean.file), wanted = await samples((await start(right).done).clean.file);
  assert.ok(sideOf(out, 0).equals(await samples(one.clean.file)));
  assert.ok(sideOf(out, 1).equals(wanted));
});

test("a short stereo recording already in memory gives the same file", async () => {
  const left = recording(23.4), right = guest(left.length);
  const decoded = { length: left.length, numberOfChannels: 2, getChannelData: c => c ? right : left };
  const stored = await start(left, { right, decoded }).done, streamed = await start(left, { right }).done;
  for (const key of ["original", "clean"]) {
    assert.ok((await samples(stored[key].file)).equals(await samples(streamed[key].file)), key);
  }
});

// Talk with a pause of three seconds that crosses a block edge, and one on the left side only.
const talk = () => {
  const left = recording(50), right = guest(left.length);
  for (const side of [left, right]) side.fill(0, 48000 * 18, 48000 * 21);
  left.fill(0, 48000 * 30, 48000 * 34);
  return { left, right };
};
test("Shorten pauses works on a stored recording and cuts both sides at the same instants", async () => {
  const { left, right } = talk(), go = new AbortController().signal;
  for (const sides of [[left], [left, right]]) {
    const stored = await start(left, { right: sides[1] }).done;
    const { cuts, removedSeconds, audio } = await stored.shorten(go);
    // In mono both gaps are quiet. In stereo somebody talks through the second one.
    assert.equal(cuts, sides.length === 1 ? 2 : 1);
    const { file, seconds, channels } = stored.shortened;
    assert.equal(channels, sides.length);
    assert.ok(Math.abs(seconds + removedSeconds - 50) < 1e-9);
    assert.equal(file.size, 44 + Math.round(seconds * 48000) * 2 * channels);
    assert.ok(Math.abs(audio.length - seconds * 10) <= 1, "one bar for every tenth of a second");
    const whole = await samples(stored.clean.file), got = await samples(file);
    const byte = second => Math.round(second * 48000) * 2 * channels;
    let moved = 0;
    // Every stretch of talk is the stored one, both sides together, and only its start moves.
    for (const [from, to, gap] of channels === 1 ? [[0, 18, 0], [21, 30, 3], [34, 50, 4]] : [[0, 18, 0], [21, 50, 3]]) {
      const at = got.indexOf(whole.subarray(byte(from), byte(from + 0.5)));
      const earlier = byte(from) - at - moved;
      assert.ok(at >= 0 && got.subarray(at, at + byte(to - from)).equals(whole.subarray(byte(from), byte(to))), `${from} s in ${channels}`);
      // A pause keeps 0.45 seconds. The voice fades into it for a few hundredths more.
      assert.ok(gap ? Math.abs(earlier - byte(gap - 0.45)) < byte(0.1) : earlier === 0, `${earlier} bytes earlier`);
      moved += earlier;
    }
    assert.equal(whole.length - got.length, moved);
  }
  // Hiss that comes and goes on an empty side hides no pause in the voice on the other one.
  const hiss = left.map((_, i) => (i % 48000 < 4800 ? 0.0024 : 0.0004) * Math.sin(i * i));
  for (const right of [hiss, null]) {
    const stored = await start(right ? left : hiss, { right: right ?? left }).done;
    assert.equal((await stored.shorten(go)).cuts, 2, right ? "voice on the left" : "voice on the right");
    assert.equal(stored.shortened.channels, 2);
  }
  const steady = await start(recording(25)).done;
  assert.deepEqual(await steady.shorten(go), { cuts: 0 });
  const stopped = await start(left).done;
  await assert.rejects(stopped.shorten(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(stopped.shortened, undefined);
});

test("Speech to Text gets a one-sided voice at its full level, and stereo as one channel once it would pass the limit", async () => {
  const pcm = recording(22.3), hiss = pcm.map((_, i) => 0.001 * Math.sin(i * i));
  for (const [right, wanted] of [[hiss, pcm], [guest(pcm.length), null]]) {
    const stored = await start(pcm, { right }).done;
    if (!wanted) assert.equal(await stored.speech("clean"), stored.clean.file);
    if (!wanted) Object.defineProperty(stored.original.file, "size", { value: MAX_FILE_MB * 2 ** 20 + 1 });
    const one = await stored.speech("original");
    const got = await samples(one), mixed = wanted ? pcm16(wanted) : pcm16(pcm.map((v, i) => (v + right[i]) / 2));
    assert.equal(Buffer.from(await one.slice(0, 44).arrayBuffer()).readUInt16LE(22), 1);
    assert.equal(got.length, mixed.length);
    let most = 0;
    for (let i = 0; i < got.length; i += 2) most = Math.max(most, Math.abs(got.readInt16LE(i) - mixed.readInt16LE(i)));
    assert.ok(most <= 1, wanted ? "the voice keeps its level" : "both people are heard");
  }
});

test("a quiet lead-in cannot hide a reversed mic pair or count as sound on its own", async () => {
  const pcm = recording(1);
  pcm.fill(4 / 32768, 0, 8192);
  const reversed = () => start(pcm, { right: pcm.map(v => -v) }).done;
  const dialogue = await reversed();
  assert.ok((await samples(dialogue.original.file)).equals(pcm16(pcm)));
  pcm.fill(4 / 32768);
  const noise = await reversed();
  assert.ok(noise.silent);
  // Too quiet to tell which way a cable is wired, so Original keeps both sides as they were.
  assert.ok((await samples(noise.original.file)).equals(pcm16(both(pcm, pcm.map(v => -v)))));
});

test("Cancel during the polarity scan stops decoding before cleanup starts", async () => {
  const pcm = recording(8);
  const run = start(pcm, { right: pcm.map(v => -v) });
  while (run.log.length < 3 && !run.source.closed) await nextTask();
  run.controller.abort();
  await assert.rejects(run.done, { name: "AbortError" });
  assert.ok(run.source.disposed && run.source.closed);
  assert.deepEqual(run.progress, []);
  assert.equal(run.denoiser.states, 0);
});

test("blocks join into the whole recording, sample for sample", async () => {
  // Three full 20-second blocks and a short last one.
  const pcm = recording(67.3);
  const run = start(pcm);
  const { clean, original, silent } = await run.done;
  assert.ok((await samples(original.file)).equals(pcm16(pcm)), "Original is the recording");
  assert.equal(silent, false);

  // Each block is held back by the model's delay, and the mix carries over.
  const wanted = scaledSamples(pcm, 0.5);
  const ends = [20, 40, 60, 67.3].map(s => Math.round(48000 * s) - (s === 67.3 ? 0 : 960));
  const state = {};
  ends.forEach((end, i) => {
    const from = ends[i - 1] ?? 0;
    keepVoice(wanted.subarray(from, end), pcm.subarray(from, end), new Float32Array(Math.ceil((end - from) / 480)).fill(0.9), 480, state);
  });
  assert.ok((await samples(clean.file)).equals(pcm16(wanted)), "Cleaned matches the mix block by block");
  assert.equal(run.denoiser.states, 0);
  assert.ok(run.source.closed && run.source.disposed);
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

test("a packet that cannot be decoded fails the job and frees the model", async () => {
  const run = start(recording(70), { failAt: 48000 * 45 });
  await assert.rejects(run.done, /Broken packet/);
  assert.equal(run.denoiser.states, 0);
  assert.ok(run.source.disposed);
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
