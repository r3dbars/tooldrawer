// Reading and saving in Edit Video, on real MP4 files with stand-in codecs. Every
// picture carries its frame number and every sound sample its own position, so a
// saved file shows exactly which moments it kept and when they play.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AudioSample, BlobSource, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource,
  EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, VideoSample,
  registerDecoder, registerEncoder,
} from "mediabunny";
import { clearSaved, exportVideo, lookTimes, openVideo, planReads, protectScenes, sceneChanges, speech } from "../src/tools/edit-video/media.js";

const RATE = 48000, FPS = 25, BLOCK = 1024, SCALE = 2 ** 23;
const VIDEO = { codec: "avc1.42c00a", codedWidth: 32, codedHeight: 32, description: Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex")) };
const AUDIO = { codec: "mp4a.40.2", numberOfChannels: 2, sampleRate: RATE, description: Uint8Array.of(0x11, 0x90) };
const nal = (id, key, pad = 0) => {
  const data = new Uint8Array(8 + pad).fill(128);
  new DataView(data.buffer).setUint32(0, 4 + pad);
  data.set([key ? 0x65 : 0x41, id >> 8, id & 255], 4);
  return data;
};
const idOf = data => data[5] * 256 + data[6];

// What the fakes should do in the current test.
let mode = {}, open = 0;
const track = sample => {
  open++;
  const close = sample.close.bind(sample);
  let closed = false;
  sample.close = () => {
    if (!closed) open--;
    closed = true;
    close();
  };
  return sample;
};
registerDecoder(class extends CustomVideoDecoder {
  static supports(codec) { return codec === "avc" && !mode.noPicture; }
  init() {}
  decode(packet) {
    const id = idOf(packet.data), pixels = new Uint8Array(32 * 32 * 4);
    if (id === mode.breakAt) throw new Error("broken picture");
    for (let i = 0; i < pixels.length; i += 4) pixels.set([id >> 8, id & 255, 0, 255], i);
    this.onSample(track(new VideoSample(pixels, { format: "RGBA", codedWidth: 32, codedHeight: 32, timestamp: packet.timestamp, duration: packet.duration })));
  }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports(codec) { return codec === "aac"; }
  init() {}
  // Like a real browser, follows its own count instead of the packet times.
  decode(packet) {
    this.at ??= packet.timestamp;
    const data = new Float32Array(packet.data.slice().buffer);
    this.onSample(track(new AudioSample({ data, format: "f32-planar", numberOfChannels: 2, sampleRate: RATE, timestamp: this.at })));
    this.at += BLOCK / RATE;
  }
  flush() { this.at = undefined; }
  close() {}
});
registerEncoder(class extends CustomVideoEncoder {
  static supports(codec, config) { return codec === "avc" && config.bitrate < 5e6; }
  init() {}
  async encode(sample, { keyFrame }) {
    if (mode.onFrame) await mode.onFrame(sample);
    const pixels = new Uint8Array(sample.allocationSize({ format: "RGBA" }));
    await sample.copyTo(pixels, { format: "RGBA" });
    this.onPacket(new EncodedPacket(nal(pixels[0] * 256 + pixels[1], keyFrame), keyFrame ? "key" : "delta", sample.timestamp, sample.duration), { decoderConfig: VIDEO });
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomAudioEncoder {
  static supports(codec, config) { return codec === "aac" && config.sampleRate === RATE; }
  init() { this.left = []; this.right = []; this.sent = 0; }
  encode(sample) {
    for (const [c, list] of [this.left, this.right].entries()) {
      const plane = new Float32Array(sample.numberOfFrames);
      sample.copyTo(plane, { planeIndex: c, format: "f32-planar" });
      for (const v of plane) list.push(v);
    }
    while (this.left.length >= BLOCK) this.send();
  }
  send() {
    const data = new Float32Array(2 * BLOCK);
    data.set(this.left.splice(0, BLOCK));
    data.set(this.right.splice(0, BLOCK), BLOCK);
    this.onPacket(new EncodedPacket(new Uint8Array(data.buffer), "key", this.sent / RATE, BLOCK / RATE), { decoderConfig: AUDIO });
    this.sent += BLOCK;
  }
  flush() { if (this.left.length) this.send(); }
  close() {}
});

// `skip(n)` is extra silence, in samples, that the file's clock has gained by packet n.
async function video({ seconds = 8, frames = Math.round(seconds * FPS), skip = () => 0, frameTime = i => i / FPS, sound = true, picture = true, pad = 0 } = {}) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource("avc"), sounds = new EncodedAudioPacketSource("aac");
  if (picture) output.addVideoTrack(pictures);
  if (sound) output.addAudioTrack(sounds);
  await output.start();
  if (picture) for (let i = 0; i < frames; i++) await pictures.add(new EncodedPacket(nal(i, i % FPS === 0, pad), i % FPS ? "delta" : "key", frameTime(i), frameTime(i + 1) - frameTime(i)), { decoderConfig: VIDEO });
  if (sound) for (let n = 0; (n * BLOCK + skip(n)) / RATE < seconds; n++) {
    const from = n * BLOCK + skip(n), data = new Float32Array(2 * BLOCK);
    for (let i = 0; i < BLOCK; i++) data[BLOCK + i] = -(data[i] = (from + i + 1) / SCALE);
    await sounds.add(new EncodedPacket(new Uint8Array(data.buffer), "key", from / RATE, BLOCK / RATE), { decoderConfig: AUDIO });
  }
  await output.finalize();
  return new Blob([output.target.buffer], { type: "video/mp4" });
}

// The saved file: which source frame shows from when, and the source position
// (in samples) of the sound at any moment.
async function read(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const [picture, sound] = [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()];
  const frames = [], heard = [];
  for await (const packet of new EncodedPacketSink(picture).packets()) frames.push({ id: idOf(packet.data), at: packet.timestamp, end: packet.timestamp + packet.duration });
  for await (const packet of new EncodedPacketSink(sound).packets()) {
    assert.ok(Math.abs(packet.timestamp * RATE - heard.length) < 1, "sound packets follow each other");
    for (const v of new Float32Array(packet.data.slice().buffer).subarray(0, BLOCK)) heard.push(v);
  }
  const lengths = [await picture.computeDuration(), await sound.computeDuration()];
  input.dispose();
  return { frames, lengths, soundAt: t => Math.round(heard[Math.round(t * RATE)] * SCALE) - 1, frameAt: t => frames.findLast(f => f.at <= t + 1e-6).id };
}
const near = (actual, expected, slack, what) => assert.ok(Math.abs(actual - expected) <= slack, `${what}: ${actual} is not within ${slack} of ${expected}`);
const save = async (file, kept, options) => {
  const result = await exportVideo(file, kept, options);
  return { ...result, ...await read(result.blob) };
};
// Every kept moment plays at its place in the new video, picture and sound alike.
function inStep({ frames, lengths, soundAt, frameAt }, kept, { fps = FPS } = {}) {
  let before = 0;
  for (const [from, to] of kept) {
    for (let t = from + 0.02; t < to - 0.02; t += 0.037) {
      near(soundAt(before + t - from) / RATE, t, 1.5 / RATE, "sound at " + t);
      near(frameAt(before + t - from) / fps, t, 1 / fps + 0.003, "picture at " + t);
    }
    before += to - from;
  }
  lengths.forEach(length => near(length, before, 0.03, "length"));
  assert.equal(frames[0].at, 0);
  frames.slice(1).forEach((frame, i) => near(frame.at, frames[i].end, 1e-3, "frames leave no gap"));
}
test.beforeEach(() => { mode = {}; });
const settle = () => new Promise(done => setTimeout(done, 20));

test("a saved video holds exactly the kept moments, with sound and picture in step", async () => {
  const kept = [[0, 1.234], [1.301, 2.718], [2.9, 3.1], [6.02, 8]], seen = [];
  const out = await save(await video(), kept, { onProgress: f => seen.push(f) });
  assert.equal(out.mp4, true);
  assert.equal(out.blob.type, "video/mp4");
  assert.equal(new TextDecoder().decode((await out.blob.arrayBuffer()).slice(4, 8)), "ftyp");
  inStep(out, kept);
  assert.deepEqual(seen, seen.slice().sort((a, b) => a - b));
  assert.equal(seen.at(-1), 1);
  await settle();
  assert.equal(open, 0, "every decoded frame was released");
});

test("a hundred cuts do not add up to drift", async () => {
  const kept = Array.from({ length: 100 }, (_, i) => [i * 0.2 + 0.0137, i * 0.2 + 0.1511]);
  inStep(await save(await video({ seconds: 20 }), kept), kept);
});

test("small gaps in the recording keep their time instead of shifting the sound", async () => {
  // 10 ms lost every ten packets, which a decoder's own count would swallow.
  const file = await video({ skip: n => Math.floor(n / 10) * 480 }), kept = [[0.5, 1], [6.5, 7.5]];
  const { soundAt } = await save(file, kept);
  let checked = 0;
  for (const [t, from] of [[0.1, 0.5], [0.4, 0.5], [0.7, 6], [1.3, 6]]) {
    const at = soundAt(t);
    if (at < 0) continue; // Landed in one of the gaps.
    near(at / RATE, t + from, 1.5 / RATE, "sound at " + t);
    checked++;
  }
  assert.ok(checked >= 2);
});

test("the recognizer hears the same clock as the file", async () => {
  const { input, audio, length } = await openVideo(await video({ skip: n => n >= 100 ? RATE : 0, seconds: 5 }));
  let total = 0;
  const parts = [];
  for await (const block of speech(audio)) {
    parts.push(block);
    total += block.length;
  }
  input.dispose();
  near(total / 16000, length, 0.01, "length of the sound");
  // The two sides cancel out in mono, so only the length matters here.
  assert.ok(parts.every(part => part.every(Number.isFinite)));
});

test("odd frame times and a picture that starts late or stops early leave no hole", async () => {
  const late = await video({ frames: 100, frameTime: i => 0.3 + i / FPS + (i % 3) * 0.006 });
  const out = await save(late, [[0, 1], [3, 8]]);
  assert.equal(out.frames[0].at, 0);
  assert.equal(out.frames[0].id, 0);
  out.lengths.forEach(length => near(length, 6, 0.03, "length"));
  assert.equal(out.frames.at(-1).id, 99);
});

test("a cut inside one frame keeps the picture steady", async () => {
  const kept = [[0, 1.01], [1.02, 1.0405], [1.05, 2]], out = await save(await video({ seconds: 3 }), kept);
  inStep(out, kept);
  assert.ok(out.frames.every(frame => frame.end - frame.at > 0.0019), "no flash frames");
});

test("joins are faded so they do not click, and the ends of the video are not", async () => {
  const file = await video({ seconds: 3 }), { soundAt } = await save(file, [[0, 1], [2, 3]]);
  assert.equal(soundAt(0), 0);
  assert.equal(soundAt(1), -1);
  near(soundAt(1 + 0.0065) / RATE, 2.0065, 1.5 / RATE, "after the fade");
  near(soundAt(0.99) / RATE, 0.99, 1.5 / RATE, "before the fade");
});

test("ranges are tidied, and an empty edit is refused in plain words", async () => {
  const file = await video({ seconds: 2 });
  inStep(await save(file, [[1, 99], [0, 0.5], [0.4, 0.6], [0.7, 0.7]]), [[0, 0.6], [1, 2]]);
  await assert.rejects(exportVideo(file, []), { plain: true, code: "empty_input" });
});

test("cancelling stops at once, rejects with the reason and releases every frame", async () => {
  const file = await video(), controller = new AbortController(), reason = new Error("Changed my mind");
  let frames = 0;
  mode.onFrame = () => { if (++frames === 10) controller.abort(reason); };
  await assert.rejects(exportVideo(file, [[0, 8]], { signal: controller.signal }), error => error === reason);
  await settle();
  assert.ok(frames < 20, frames + " frames were encoded");
  assert.equal(open, 0);
  await assert.rejects(exportVideo(file, [[0, 8]], { signal: controller.signal }), error => error === reason);
});

test("a broken picture or encoder fails the save and leaves nothing open", async () => {
  const file = await video();
  mode.breakAt = 60;
  await assert.rejects(exportVideo(file, [[0, 8]]), /broken picture/);
  mode = { onFrame() { throw new Error("encoder gone"); } };
  await assert.rejects(exportVideo(file, [[0, 8]]), /encoder gone/);
  await settle();
  assert.equal(open, 0);
});

test("files that cannot be edited say why", async () => {
  await assert.rejects(openVideo(new Blob(["not a video"])), { plain: true, code: "unsupported_format" });
  await assert.rejects(openVideo(await video({ sound: false })), { plain: true, message: /no sound/ });
  await assert.rejects(openVideo(await video({ picture: false })), { plain: true, message: /no picture/ });
  const file = await video({ seconds: 1 });
  // Known on opening, before anyone waits for the analysis.
  mode = { noPicture: true };
  await assert.rejects(openVideo(file), { plain: true, code: "unsupported_format" });
  mode = {};
  // About 6 Mbit/s, which the stand-in encoder refuses.
  await assert.rejects(openVideo(await video({ seconds: 1, pad: 30000 })), { plain: true, code: "not_supported" });
  await settle();
  assert.equal(open, 0);
});

// A small stand-in for the browser's private storage and its locks.
function storage() {
  const files = new Map(), locks = new Map();
  const missing = () => Object.assign(new Error("missing"), { name: "NotFoundError" });
  const handle = name => ({
    getFile: async () => Object.assign(new Blob([files.get(name)]), { lastModified: Date.now() }),
    async createWritable() {
      let data = new Uint8Array(0);
      return {
        async write({ data: part, position }) {
          if (files.full) throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
          if (position + part.length > data.length) {
            const more = new Uint8Array(position + part.length);
            more.set(data);
            data = more;
          }
          data.set(part, position);
        },
        async close() { files.set(name, data); },
        async abort() {},
      };
    },
  });
  const place = {
    async getFileHandle(name) {
      files.set(name, new Uint8Array(0));
      return handle(name);
    },
    async removeEntry(name) { if (!files.delete(name)) throw missing(); },
    async* entries() { for (const name of [...files.keys()]) yield [name, handle(name)]; },
  };
  return {
    files,
    navigator: {
      storage: { getDirectory: async () => ({ getDirectoryHandle: async () => place }) },
      locks: {
        async request(name, run) {
          locks.set(name, true);
          await run();
          locks.delete(name);
        },
        query: async () => ({ held: [...locks.keys()].map(name => ({ name })) }),
      },
    },
  };
}
test("the stored copy is removed when it is no longer wanted, or was left behind", async t => {
  const { files, navigator } = storage(), real = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: navigator, configurable: true });
  t.after(() => Object.defineProperty(globalThis, "navigator", real));
  const file = await video({ seconds: 2 });
  files.set("from-a-crashed-tab", new Uint8Array(9));

  const first = await save(file, [[0, 1]]);
  inStep(first, [[0, 1]]);
  assert.deepEqual([...files.keys()], [first.scratch], "the old file is gone and the new one is there");
  const second = await exportVideo(file, [[1, 2]]);
  assert.equal(files.size, 2, "a finished video still in use survives the next export");
  await clearSaved(first.scratch);
  assert.deepEqual([...files.keys()], [second.scratch]);
  await clearSaved(second.scratch);
  assert.equal(files.size, 0);

  const controller = new AbortController();
  mode.onFrame = () => controller.abort();
  await assert.rejects(exportVideo(file, [[0, 2]], { signal: controller.signal }), { name: "AbortError" });
  assert.equal(files.size, 0, "a cancelled export leaves nothing behind");
  mode = {};
  files.full = true;
  await assert.rejects(exportVideo(file, [[0, 2]]), { plain: true, code: "quota_exceeded" });
  assert.equal(files.size, 0, "nor does a full disk");
});

test("nearby ranges are read together and far ones apart", () => {
  const runs = planReads([[0, 1], [1.5, 2], [10, 11]]);
  assert.deepEqual(runs.map(({ from, to, pieces }) => [from, to, pieces.map(piece => piece.before)]), [[0, 2, [0, 1]], [10, 11, [1.5]]]);
});

// ---- Pauses that show something ----
const shot = (value, change = 0, share = 0) => Uint8ClampedArray.from({ length: 48 * 27 * 4 }, (_, i) => i % 4 === 3 ? 255 : value + (i < 48 * 27 * 4 * share ? change : 0));
test("a new shot, a flash and a new line on a slide all count as content", () => {
  assert.equal(sceneChanges([shot(50), shot(50), shot(120), shot(120)]), true, "cut to another shot");
  assert.equal(sceneChanges([shot(50), shot(120), shot(50)]), true, "a shot that comes and goes");
  assert.equal(sceneChanges([shot(50), shot(62), shot(74), shot(86)]), true, "a slow fade");
  assert.equal(sceneChanges([shot(255), shot(255), shot(255, -60, 0.03), shot(255, -60, 0.03)]), true, "a line appears");
});
test("someone sitting there, moving a little, does not", () => {
  assert.equal(sceneChanges([shot(50), shot(52), shot(55), shot(51)]), false);
  assert.equal(sceneChanges([shot(200), shot(200), shot(200)]), false);
});
test("a pause is checked on both sides and throughout", () => {
  const short = lookTimes({ start: 2, end: 3 }), long = lookTimes({ start: 0, end: 600 });
  assert.ok(short[0] < 2 && short.at(-1) > 3 && short.length === 5);
  assert.equal(long.length, 42);
  assert.deepEqual(long, long.slice().sort((a, b) => a - b));
});

test("pauses with a picture change wait for a person, and so does anything unclear", async t => {
  // Draws the frame number as a shade: frames from 100 on are a different shot.
  const draw = VideoSample.prototype.draw;
  t.after(() => {
    VideoSample.prototype.draw = draw;
    delete globalThis.OffscreenCanvas;
  });
  let shade = 0;
  VideoSample.prototype.draw = function() { shade = this.timestamp >= 4 ? 200 : 40 + Math.round(this.timestamp * FPS) % 23; };
  globalThis.OffscreenCanvas = class { getContext() { return { getImageData: () => ({ data: shot(shade) }) }; } };
  const file = await video(), pause = (start, end) => ({ pause: true, start, end });
  const pieces = [pause(0, 0.8), { text: "hello", start: 0.8, end: 1 }, pause(1, 2.4), pause(3.2, 4.8), pause(5, 6.5)];
  await protectScenes(file, pieces, new AbortController().signal);
  assert.deepEqual(pieces.map(piece => piece.manual), [undefined, undefined, false, true, false]);

  mode.breakAt = 30;
  await protectScenes(file, pieces);
  assert.deepEqual(pieces.map(piece => piece.manual), [undefined, undefined, true, true, false]);
  mode = { noPicture: true };
  await protectScenes(file, pieces);
  assert.ok(pieces.filter(piece => piece.pause).slice(1).every(piece => piece.manual));
  mode = {};
  delete globalThis.OffscreenCanvas;
  await protectScenes(file, pieces);
  assert.ok(pieces.at(-1).manual, "no way to look");
  await assert.rejects(protectScenes(file, pieces, AbortSignal.abort()), { name: "AbortError" });
  await settle();
  assert.equal(open, 0);
});
