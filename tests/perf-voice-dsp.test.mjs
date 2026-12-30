import test from "node:test";
import assert from "node:assert/strict";
import { packVoice } from "../src/tools/voice-pcm.js";
import { mixMono } from "../src/tools/mono.js";
import { encodeWav } from "../src/tools/encode-wav.js";
import { continuesSentence } from "../src/tools/voice-boundary.js";
import { leadTime, Forecast, SpeechQueue } from "../src/tools/voice-stream.mjs";
import { voiceFrame } from "../src/tools/voice-frame.js";

function makeRng(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function refPackVoice(pcm, sampling_rate) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (!Number.isFinite(peak) || peak < 0.00001) throw new Error("Invalid voice output");
  const audio = new Uint8Array(pcm.length * 2);
  const samples = new DataView(audio.buffer);
  const peaks = new Float32Array(Math.ceil(pcm.length / 96));
  for (let i = 0; i < pcm.length; i++) {
    const value = Math.max(-1, Math.min(1, pcm[i]));
    samples.setInt16(i * 2, value * 0x7fff, true);
    peaks[Math.floor(i / 96)] += value * value;
  }
  for (let i = 0; i < peaks.length; i++) {
    peaks[i] = Math.sqrt(peaks[i] / Math.min(96, pcm.length - i * 96));
  }
  return { audio, peaks, sampling_rate };
}

function refMixMono(decoded) {
  const channels = decoded.numberOfChannels;
  if (!decoded.length || !channels) throw new Error("No audio");
  const mono = decoded.getChannelData(0);
  if (channels === 1) return mono;
  const second = decoded.getChannelData(1);
  for (let i = 0; i < mono.length; i++) {
    mono[i] = Math.fround(0 + mono[i] / channels) + second[i] / channels;
  }
  for (let c = 2; c < channels; c++) {
    const channel = decoded.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels;
  }
  return mono;
}

// Keep the reference word-based, independent of the compact browser regex.
const openers = new Set([
  "The", "There", "Their", "Than", "That", "Then", "They", "This", "These", "Those",
  "He", "We", "Her", "Here", "I", "If", "In", "It", "Its", "A", "An", "As", "At",
  "And", "On", "Or", "Our", "No", "Now", "Next", "What", "When", "Where", "Which",
  "While", "Who", "Why", "She", "You", "But", "So", "My", "His", "How",
]);

function refContinuesSentence(text, dotIndex) {
  const rest = text.slice(dotIndex + 1, dotIndex + 99);
  if (text[dotIndex] !== "." || !rest.trim()) return false;
  if (/^[\p{L}\p{N}]/u.test(rest)) return true;
  const left = text.slice(Math.max(0, dotIndex - 24), dotIndex);
  const word = /[\p{L}.]*$/u.exec(left)[0];
  if (/^(?:Dr|Drs|Mr|Mrs|Ms|Prof|St|vs|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/.test(word)) return true;
  if (["e.g", "i.e"].includes(word.toLowerCase())) return true;
  if (/\d ?(?:lbs?|in)$/.test(left) || /^(?:Approx|approx)$/.test(word)) return /^\s+[\p{Ll}\p{N}$€£]/u.test(rest);
  const dotted = /^(?:\p{L}\.)+\p{L}$/u.test(word);
  const initial = word !== "I" && /^\p{Lu}$/u.test(word) && /^\s+(?:\p{Lu}[.\p{Ll}]|\p{Ll})/u.test(rest);
  if (!dotted && !initial) return false;
  const next = rest.trimStart();
  return /^\p{Lu}\./u.test(next) || !openers.has(/^\p{L}+/u.exec(next)?.[0]);
}

function refStretch(input, rate) {
  if (rate === 1) return input;
  const hop = Math.min(480, input.length >> 2 || 1);
  const output = new Float32Array(Math.round(input.length / rate));
  output.set(input.subarray(0, Math.min(hop * 2, output.length)));
  for (let i = hop; i < output.length; i += hop) {
    const left = output.length - i, last = input.length - Math.min(2 * hop, left);
    const target = left > 2 * hop ? Math.min(last, Math.round(i * rate)) : last;
    let best = target, score = -Infinity;
    const size = Math.min(hop, left);
    for (let j = Math.max(0, target - 180); j <= Math.min(target + 180, last); j += 2) {
      let xy = 0, xx = .00001;
      for (let k = 0; k < size; k += 4) {
        xy += output[i + k] * input[j + k];
        xx += input[j + k] ** 2;
      }
      const match = xy / Math.sqrt(xx);
      if (match > score) { score = match; best = j; }
    }
    for (let k = 0; k < size; k++) output[i + k] += (input[best + k] - output[i + k]) * k / hop;
    if (i + hop < output.length) output.set(input.subarray(best + hop, best + hop + Math.min(hop, output.length - i - hop)), i + hop);
  }
  return output;
}

test("packVoice is self-contained under .toString() serialization and bit-exact on PCM16 bytes", () => {
  // Exact worker serialization pattern used by engine-runtime.js.
  const serialized = new Function(`return (${packVoice.toString()});`)();
  const rng = makeRng(1337);

  for (const len of [1, 2, 3, 4, 95, 96, 97, 191, 192, 193, 24047]) {
    const pcm = new Float32Array(len);
    for (let i = 0; i < len; i++) pcm[i] = (rng() * 2 - 1) * 1.25;
    if (len >= 6) {
      pcm[0] = -0;
      pcm[1] = 1.5;
      pcm[2] = -1.5;
      pcm[3] = 3e38;
      pcm[4] = -3e38;
    }
    const ref = refPackVoice(pcm, 24000);
    const direct = packVoice(pcm, 24000);
    const fromStr = serialized(pcm, 24000);

    assert.deepEqual(direct.audio, ref.audio, `direct PCM bytes len=${len}`);
    assert.deepEqual(fromStr.audio, ref.audio, `serialized PCM bytes len=${len}`);
    assert.deepEqual(fromStr.peaks, direct.peaks, `serialized peaks len=${len}`);
    assert.equal(direct.sampling_rate, 24000);
    assert.equal(direct.peaks.length, ref.peaks.length);
    for (let b = 0; b < ref.peaks.length; b++) {
      assert.ok(Math.abs(direct.peaks[b] - ref.peaks[b]) < 1e-6, `peak bin ${b} len=${len}`);
    }
  }

  // Sparse sample barely above threshold inside a multi-block silent buffer.
  const sparse = new Float32Array(200);
  sparse[100] = 2e-5;
  assert.deepEqual(serialized(sparse, 24000).audio, refPackVoice(sparse, 24000).audio);

  // Non-finite samples in full block, tail block, and quiet buffers all throw identically.
  const nanFull = new Float32Array(192).fill(0.5); nanFull[50] = NaN;
  const nanTail = new Float32Array(100).fill(0.5); nanTail[99] = NaN;
  const infFull = new Float32Array(192).fill(0.5); infFull[120] = -Infinity;
  const infTail = new Float32Array(100).fill(0.5); infTail[98] = Infinity;
  for (const bad of [
    new Float32Array(0), new Float32Array(192), Float32Array.of(-0, 0),
    new Float32Array(192).fill(9.9e-6), nanFull, nanTail, infFull, infTail, [0.5, undefined],
  ]) {
    assert.throws(() => serialized(bad, 24000), { message: "Invalid voice output" });
  }
});

test("mixMono is bitwise identical to reference Float32 mixing across channel counts and edge values", () => {
  assert.throws(() => mixMono({ numberOfChannels: 0, length: 10, getChannelData() {} }), { message: "No audio" });
  assert.throws(() => mixMono({ numberOfChannels: 2, length: 0, getChannelData() {} }), { message: "No audio" });

  const rng = makeRng(2026);
  for (const ch of [1, 2, 3, 4, 5, 6, 7, 8, 9, 12]) {
    for (const len of [1, 2, 3, 5, 4095, 4096, 4097, 8199]) {
      const base = Array.from({ length: ch }, () => {
        const buf = new Float32Array(len);
        for (let i = 0; i < len; i++) buf[i] = (rng() * 2 - 1);
        buf[0] = -0;
        if (len > 1) buf[1] = 1.401298464324817e-45;
        if (len > 2) buf[2] = -1.401298464324817e-45;
        if (len > 3) buf[3] = 3.4028234663852886e+38;
        return buf;
      });
      const refCh = base.map(b => b.slice());
      const gotCh = base.map(b => b.slice());
      const ref = refMixMono({ numberOfChannels: ch, length: len, getChannelData: i => refCh[i] });
      const got = mixMono({ numberOfChannels: ch, length: len, getChannelData: i => gotCh[i] });
      assert.equal(got, gotCh[0], `in-place ${ch}ch len=${len}`);
      assert.deepEqual(
        new Uint32Array(got.buffer, got.byteOffset, got.length),
        new Uint32Array(ref.buffer, ref.byteOffset, ref.length),
        `bitwise parity ${ch}ch len=${len}`,
      );
    }
  }
});

test("encodeWav produces exact RIFF headers and independent back-to-back Blobs", async () => {
  const c1 = new Uint8Array([1, 2, 3, 4, 5, 6]);
  const c2 = new Uint8Array([9, 8, 7, 6]);
  // Create multiple Blobs before reading any of them to verify scratch header reuse safety.
  const bEmpty = encodeWav([], 16000);
  const bOne = encodeWav([c1], 24000);
  const bTwo = encodeWav([c1, c2], 48000);

  const checkHeader = (bytes, rate, dataLen) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    assert.equal(String.fromCharCode(...bytes.subarray(0, 4)), "RIFF");
    assert.equal(view.getUint32(4, true), 36 + dataLen);
    assert.equal(String.fromCharCode(...bytes.subarray(8, 16)), "WAVEfmt ");
    assert.equal(view.getUint32(16, true), 16);
    assert.equal(view.getUint16(20, true), 1);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(24, true), rate);
    assert.equal(view.getUint32(28, true), rate * 2);
    assert.equal(view.getUint16(32, true), 2);
    assert.equal(view.getUint16(34, true), 16);
    assert.equal(String.fromCharCode(...bytes.subarray(36, 40)), "data");
    assert.equal(view.getUint32(40, true), dataLen);
  };

  const uEmpty = new Uint8Array(await bEmpty.arrayBuffer());
  const uOne = new Uint8Array(await bOne.arrayBuffer());
  const uTwo = new Uint8Array(await bTwo.arrayBuffer());
  assert.equal(bEmpty.type, "audio/wav");
  checkHeader(uEmpty, 16000, 0);
  checkHeader(uOne, 24000, 6);
  assert.deepEqual(uOne.subarray(44), c1);
  checkHeader(uTwo, 48000, 10);
  assert.deepEqual(uTwo.subarray(44), new Uint8Array([...c1, ...c2]));
});

test("continuesSentence matches reference across ASCII, Unicode, surrogate pairs and edge indices", () => {
  const cases = [
    "", ".", "..", "Dr.", "Dr. ", "Dr.   ", "Dr. Rivera called.", "Mrs. Okafor and Mr. Lund.",
    "Ms. Tran agreed.", "Ask Prof. Lee.", "Red vs. blue.", "St. Louis.", "Drs. Smith and Jones.",
    "Meet J. K. Avery.", "Nobody was faster than I. Then we left.", "A.I. systems grow.",
    "Fruit, e.g. apples.", "(i.e. later) we go.", "The U.S. economy.", "U.S.A. Next.",
    "U.S.A. Nextdoor.", "U.S. Army.", "At 6 P.M. ET.", "At 8:05 p.m. Then we left.",
    "E.G. When it rains.", "i.e. It worked.", "Plan B. Next we go.", "Meet J. A. Lee.",
    "Due Oct. 12.", "It is approx. 5 km.", "It is 10 in. wide.", "It is 10 in. The end.",
    "Pi is 3.14 today.", "Visit example.com now.", 'Wait... "Stop." Then silence.',
    "Café résumé naïve. Über Straße. Москва. Αθήνα.", "É. Next", "é. Next", "𐐀. Hi", "a.𐐀",
    "x.\tNext", "x.\u00A0Next", "x.\u2003Next", "Dr.\u00A0\t", "[. Hi", "{. Hi", "`. Hi", "~. Hi",
    "a".repeat(24) + "Dr. Hi", "a".repeat(23) + "Dr. Hi", "a.b.c.d.e.f.g.h.i.j.k.l.m. Hi",
  ];
  for (const text of cases) {
    for (let i = -1; i <= text.length; i++) {
      assert.equal(continuesSentence(text, i), refContinuesSentence(text, i), `${JSON.stringify(text)} @ ${i}`);
    }
  }
});

test("speech boundaries distinguish complete opener words from names and longer words", () => {
  for (const prefix of ["U.S.A.", "A.M.", "p.m.", "E.G.", "i.e.", "Dr.", "J.", "I.", "Plan B.", "É.", "5 lbs.", "Oct.", "end."]) {
    for (const gap of [" ", "\t", "\u00a0", "\n", "   "]) {
      for (const next of [...openers, "Nextdoor", "Thereafter", "Amy", "7", "5th", "K.", "lowercase", "Émile", "Army", "ET", "𐐀.", ""]) {
        const text = prefix + gap + next + " today.";
        const dot = prefix.length - 1;
        assert.equal(continuesSentence(text, dot), refContinuesSentence(text, dot), JSON.stringify(text));
      }
    }
  }
});

test("voice-stream leadTime, Forecast and SpeechQueue/stretch match reference bit-for-bit", () => {
  const future = [{ render: 0.4, seconds: 1.0 }, { render: 0.8, seconds: 0.6 }, { render: 0.5, seconds: 1.2 }];
  assert.equal(leadTime(0.5, 1.25, future, 0.1), leadTime(0.5, 1.25, new Set(future), 0.1));
  assert.ok(Number.isNaN(leadTime(0.5, 1, [{ render: NaN, seconds: 1 }], 0)));

  const units = [20, 65, 140, 35, 90, 110, 45];
  const f = new Forecast(units);
  assert.equal(f.fraction, 0);
  f.record(1.2, 0.4, false);
  assert.equal(f.fraction, 20 / units.reduce((a, b) => a + b, 0));
  assert.equal(f.canStart(1.2, 1, undefined), f.canStart(1.2, 1, 0));
  assert.equal(f.canStart(1.2, 1, NaN), false);
  // Manual done mutation fallback still returns exact fraction.
  f.done = 3;
  assert.equal(f.fraction, (20 + 65 + 140) / units.reduce((a, b) => a + b, 0));

  const tone = (n, period) => {
    const i16 = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const t = 2 * Math.PI * i / period;
      const v = .5 * Math.sin(t) + .25 * Math.sin(2 * t + 1) + .12 * Math.sin(3 * t + 2);
      i16[i] = Math.round(v * 32767);
    }
    return i16;
  };
  const signals = [
    tone(1, 137), tone(2, 137), tone(3, 137), tone(37, 13), tone(240, 137),
    tone(1000, 136), tone(1919, 137), tone(4801, 137), new Int16Array(2400),
    Int16Array.from({ length: 2400 }, (_, i) => ((i >> 5) & 1) ? 16384 : -16384),
    Int16Array.from({ length: 2400 }, (_, i) => i % 200 === 0 ? 32767 : 1),
  ];

  for (const rate of [0.8, 1, 1.25, 1.5, 2]) {
    const scheduled = [];
    const q = new SpeechQueue(() => {});
    q.ctx = {
      currentTime: 0,
      destination: {},
      createBuffer: (_ch, length, sr) => {
        const data = new Float32Array(length);
        return { data, duration: length / sr, copyToChannel: src => data.set(src) };
      },
      createBufferSource: () => ({
        connect() {}, disconnect() {}, stop() {},
        start() { scheduled.push(this.buffer.data); },
      }),
    };
    const parts = signals.map((i16, idx) => ({
      bytes: new Uint8Array(i16.buffer),
      start: idx,
      end: idx + 1,
    }));
    q.start(parts, rate);
    assert.equal(scheduled.length, signals.length);
    for (let idx = 0; idx < signals.length; idx++) {
      const f32 = Float32Array.from(signals[idx], x => x / 32768);
      const expected = refStretch(f32, rate);
      assert.deepEqual(
        new Uint32Array(scheduled[idx].buffer),
        new Uint32Array(expected.buffer),
        `stretch bitwise parity rate=${rate} idx=${idx} len=${signals[idx].length}`,
      );
    }
  }
});

test("voiceFrame enforces handshake proof, reports CSP/errors and forwards messages after connection", t => {
  const origDoc = globalThis.document;
  const origSelf = globalThis.self;
  const origMC = globalThis.MessageChannel;
  t.after(() => {
    globalThis.document = origDoc;
    globalThis.self = origSelf;
    globalThis.MessageChannel = origMC;
  });

  const listeners = new Map();
  let frame, port1, posted = [], hostPosts = [];
  globalThis.document = {
    createElement(tag) {
      frame = {
        tag, removed: false,
        contentWindow: { postMessage: (...args) => hostPosts.push(args) },
        remove() { this.removed = true; },
      };
      return frame;
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
    body: { append() {} },
  };
  globalThis.MessageChannel = class {
    constructor() {
      this.port1 = { postMessage: m => posted.push(m), close() { this.closed = true; } };
      this.port2 = { tag: "port2" };
      port1 = this.port1;
    }
  };

  // Opaque origin handshake flow.
  globalThis.self = { origin: "null" };
  const ch = voiceFrame();
  assert.equal(ch.postMessage.length, 1);
  assert.throws(() => ch.postMessage({ a: 1 }), { message: "Voice frame did not confirm the connection" });
  const [url, nonce] = frame.src.split("#");
  assert.equal(url, "https://tooldrawer.app/voice-engine.html");
  assert.match(nonce, /^\d+-\d+-\d+-\d+$/);

  frame.onload();
  assert.equal(frame.onload, null);
  assert.equal(hostPosts[0][0], "tooldrawer-voice-v1");
  assert.equal(hostPosts[0][1], "*");

  const received = [];
  ch.onmessage = e => received.push(e.data);
  port1.onmessage({ data: { proof: "wrong", started: true } });
  assert.deepEqual(received.at(-1), { error: "Voice frame unavailable", errorName: "VoiceHandshakeError" });
  port1.onmessage({ data: { proof: nonce, started: false, errorName: "CompileError" } });
  assert.deepEqual(received.at(-1), { error: "Voice frame unavailable", errorName: "CompileError" });
  listeners.get("securitypolicyviolation")({ effectiveDirective: "frame-src", blockedURI: "https://tooldrawer.app/voice-engine.html" });
  assert.deepEqual(received.at(-1), { error: "Voice frame unavailable", errorName: "FrameDenied" });

  port1.onmessage({ data: { proof: nonce, started: true } });
  assert.deepEqual(received.at(-1), { proof: nonce, started: true });
  ch.postMessage({ cmd: "run" });
  assert.deepEqual(posted, [{ cmd: "run" }]);
  port1.onmessage({ data: { result: "ok" } });
  assert.deepEqual(received.at(-1), { result: "ok" });

  ch.terminate();
  assert.equal(listeners.size, 0);
  assert.equal(port1.closed, true);
  assert.equal(frame.removed, true);

  // Non-opaque origin flow.
  hostPosts = [];
  globalThis.self = { origin: "https://example.com" };
  const ch2 = voiceFrame();
  assert.equal(frame.src, "https://tooldrawer.app/voice-engine.html");
  frame.onload();
  assert.equal(hostPosts[0][1], "https://tooldrawer.app");
  port1.onmessage({ data: { started: true } });
  ch2.postMessage({ cmd: "ping" });
  assert.deepEqual(posted.at(-1), { cmd: "ping" });
  ch2.terminate();
});

test("article startup covers near-term speech without projecting cold startup over every sentence", () => {
  const article = new Forecast(Array(90).fill(50));
  article.record(3, 4, false);
  assert.equal(article.canStart(3, 1, 0), false);
  article.record(3, 3, false);
  assert.equal(article.canStart(6, 1, 0), true);
  assert.equal(article.canStart(6, 2, 0), false);
  const longNext = new Forecast([50, 50, 220, 30, 30, 30]);
  longNext.record(3, 4, false);
  longNext.record(3, 3, false);
  assert.equal(longNext.canStart(6, 1, 0), false);
});
