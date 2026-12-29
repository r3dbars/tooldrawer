// Edit Video for commands and agents: one File in, one finished MP4 out. The
// files are real MP4s with stand-in codecs, and the worker's answer is scripted.
// Every picture carries its frame number, so a saved file shows what it kept.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  AudioSample, BlobSource, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource,
  EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, VideoSample, registerDecoder, registerEncoder,
} from "mediabunny";
import { build } from "esbuild";
import { run } from "../src/tools/edit-video/agent.js";
import { readSound } from "../src/tools/edit-video.js";
import { runCaptions } from "../src/tools/edit-video/captions.js";
import * as media from "../src/tools/edit-video/media.js";
import { MAX_VIDEO_MINUTES } from "../src/tools/limits.js";
import { ERROR_CODES } from "../src/telemetry/vocab.js";

const RATE = 48000, FPS = 25, BLOCK = 1024;
const VIDEO = { codec: "avc1.42c00a", codedWidth: 32, codedHeight: 32, description: Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex")) };
const AUDIO = { codec: "mp4a.40.2", numberOfChannels: 1, sampleRate: RATE, description: Uint8Array.of(0x11, 0x88) };
const nal = (id, key, pad = 0) => {
  const data = new Uint8Array(8 + pad).fill(128);
  new DataView(data.buffer).setUint32(0, 4 + pad);
  data.set([key ? 0x65 : 0x41, id >> 8, id & 255], 4);
  return data;
};
const idOf = data => data[5] * 256 + data[6];

let mode = {}, workers = [], script;
registerDecoder(class extends CustomVideoDecoder {
  static supports(codec) { return codec === "avc"; }
  init() {}
  decode(packet) {
    const id = idOf(packet.data), pixels = new Uint8Array(32 * 32 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([id >> 8, id & 255, 0, 255], i);
    this.onSample(new VideoSample(pixels, { format: "RGBA", codedWidth: 32, codedHeight: 32, timestamp: packet.timestamp, duration: packet.duration }));
  }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports(codec) { return codec === "aac"; }
  init() {}
  decode(packet) {
    if (mode.brokenSound) throw new Error("secret decoder detail");
    this.onSample(new AudioSample({ data: new Float32Array(BLOCK).fill(0.1), format: "f32-planar", numberOfChannels: 1, sampleRate: RATE, timestamp: packet.timestamp }));
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomVideoEncoder {
  // Above 1 Mbit/s only the default encoder works. At 5 Mbit/s only WebM works.
  static supports(codec, { bitrate, hardwareAcceleration }) {
    const limit = hardwareAcceleration === "prefer-software" ? 1e6 : 5e6;
    return codec === "vp9" || codec === "avc" && bitrate < limit;
  }
  init() { mode.acceleration = this.config.hardwareAcceleration; }
  async encode(sample, { keyFrame }) {
    if (mode.brokenSave) throw new Error("secret encoder detail");
    const pixels = new Uint8Array(sample.allocationSize({ format: "RGBA" }));
    await sample.copyTo(pixels, { format: "RGBA" });
    this.onPacket(new EncodedPacket(nal(pixels[0] * 256 + pixels[1], keyFrame), keyFrame ? "key" : "delta", sample.timestamp, sample.duration), { decoderConfig: VIDEO });
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomAudioEncoder {
  static supports(codec) { return codec === "aac" || codec === "opus"; }
  init() { this.waiting = 0; this.sent = 0; }
  encode(sample) {
    this.waiting += sample.numberOfFrames;
    while (this.waiting >= BLOCK) this.send();
  }
  send() {
    this.waiting = Math.max(0, this.waiting - BLOCK);
    this.onPacket(new EncodedPacket(new Uint8Array(8), "key", this.sent / RATE, BLOCK / RATE), { decoderConfig: AUDIO });
    this.sent += BLOCK;
  }
  flush() { if (this.waiting) this.send(); }
  close() {}
});

async function video({ seconds = 8, fps = FPS, heard = seconds, pad = 0 } = {}) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource("avc"), sounds = new EncodedAudioPacketSource("aac");
  output.addVideoTrack(pictures);
  output.addAudioTrack(sounds);
  await output.start();
  for (let i = 0; i < seconds * fps; i++) await pictures.add(new EncodedPacket(nal(i, i % FPS === 0, pad), i % FPS ? "delta" : "key", i / fps, 1 / fps), { decoderConfig: VIDEO });
  for (let n = 0; n * BLOCK / RATE < heard; n++) await sounds.add(new EncodedPacket(new Uint8Array(8), "key", n * BLOCK / RATE, BLOCK / RATE), { decoderConfig: AUDIO });
  await output.finalize();
  return new File([output.target.buffer], "talk.mp4", { type: "video/mp4" });
}
async function read(blob) {
  const input = new Input({ source: new BlobSource(blob), formats: [MP4] });
  const picture = await input.getPrimaryVideoTrack(), sound = await input.getPrimaryAudioTrack(), frames = new Set();
  for await (const packet of new EncodedPacketSink(picture).packets()) frames.add(idOf(packet.data));
  const out = { codecs: [await picture.getCodec(), await sound.getCodec()], lengths: [await picture.computeDuration(), await sound.computeDuration()], frames };
  input.dispose();
  return out;
}
const near = (actual, expected, slack = 0.05) => assert.ok(Math.abs(actual - expected) <= slack, `${actual} is not within ${slack} of ${expected}`);

// Hello, [um] there [short pause] again [long pause] friends.
const word = (text, start, end, more) => ({ text, start, end, ...more });
const pause = (start, end) => ({ text: "", start, end, pause: true });
const talk = () => [
  word("Hello,", 0.2, 0.8), word("um", 1, 1.4, { filler: true }), word("there.", 1.5, 2.4), pause(2.5, 3.3),
  word("Again,", 3.4, 4), pause(4.2, 5.6), word("friends.", 5.8, 7),
];
const answer = (pieces, held = 0) => worker => worker.onmessage({ data: { result: { pieces, held } } });

// Pictures during a pause: a small, steady movement, or a new shot from 5 s on.
let newShot = false;
const { draw } = VideoSample.prototype, { Worker: before } = globalThis;
test.before(() => {
  let shade = 0;
  VideoSample.prototype.draw = function() { shade = newShot && this.timestamp >= 5 ? 200 : 40 + Math.round(this.timestamp * FPS) % 23; };
  globalThis.OffscreenCanvas = class { getContext() { return { getImageData: () => ({ data: new Uint8ClampedArray(48 * 27 * 4).fill(shade) }) }; } };
  globalThis.Worker = class {
    constructor(url, options) { Object.assign(this, { url, options, ended: 0 }); workers.push(this); }
    postMessage(message) { this.sent = message; queueMicrotask(() => script(this)); }
    terminate() { this.ended++; }
  };
});
test.after(() => {
  VideoSample.prototype.draw = draw;
  delete globalThis.OffscreenCanvas;
  globalThis.Worker = before;
});
test.beforeEach(() => { mode = {}; workers = []; newShot = false; script = answer(talk()); });

test("cuts keep the MP4 when the browser cannot encode it in software", async () => {
  const file = await video({ pad: 10000 });
  const result = await run(file, { removeFillers: true, shortenPauses: true });
  assert.equal(result.blob.type, "video/mp4");
  assert.notEqual(mode.acceleration, "prefer-software");
  assert.equal(result.fillerCuts, 1);
});

test("fillers and pauses come out in one go, as a playable MP4", async () => {
  const file = await video(), told = [];
  script = worker => {
    worker.onmessage({ data: { load: { model: "speech", stage: "ready" } } });
    worker.onmessage({ data: { message: { type: "progress", fraction: 0.05, label: "x" } } });
    worker.onmessage({ data: { message: { type: "words", words: [], fraction: 0.6 } } });
    worker.onmessage({ data: { message: { type: "progress", fraction: 0.2, label: "x" } } });
    answer(talk(), 2)(worker);
  };
  const result = await run(file, { removeFillers: true, shortenPauses: true }, fraction => told.push(fraction));
  assert.equal(mode.acceleration, "prefer-software", "use repeatable H.264 encoding for cuts");
  assert.deepEqual([result.fillerCuts, result.pauseCuts, result.held], [1, 2, 2]);
  near(result.originalDurationSec, 8);
  near(result.removedSec, 0.4 + 0.8 + 1.4);
  near(result.durationSec + result.removedSec, result.originalDurationSec, 1e-6);

  assert.ok(result.blob instanceof Blob);
  assert.equal(result.blob.type, "video/mp4");
  const { codecs, lengths, frames } = await read(result.blob);
  assert.deepEqual(codecs, ["avc", "aac"]);
  lengths.forEach(length => near(length, result.durationSec));
  // The middle of each cut is gone, and the words beside it are not.
  for (const gone of [1.2, 2.9, 4.9]) assert.ok(!frames.has(gone * FPS), gone + " s is still there");
  for (const kept of [0, 0.4, 2, 3.6, 6.4, 7.6]) assert.ok(frames.has(Math.round(kept * FPS)), kept + " s is missing");

  assert.deepEqual(told, told.toSorted((a, b) => a - b), "progress never goes back");
  assert.ok(told[0] >= 0 && told.at(-1) === 1 && told.filter(fraction => fraction === 1).length === 1);

  const [worker, ...more] = workers;
  assert.equal(more.length, 0);
  assert.ok(worker.url.href.endsWith("/edit-video/worker.js"), "the worker is the file next door");
  assert.equal(worker.options.type, "module");
  near(worker.sent.pcm.length / 16000, 8);
  assert.equal(worker.ended, 1);
});

test("each cleanup can be left out", async () => {
  const file = await video();
  const fillers = await run(file, { removeFillers: true, shortenPauses: false });
  assert.deepEqual([fillers.fillerCuts, fillers.pauseCuts], [1, 0]);
  near(fillers.removedSec, 0.4);
  const pauses = await run(file, { removeFillers: false, shortenPauses: true });
  assert.deepEqual([pauses.fillerCuts, pauses.pauseCuts], [0, 2]);
  near(pauses.removedSec, 2.2);
});

test("words can be listed first, then cut by position without listening again", async () => {
  const file = await video(), { analysis, blob } = await run(file, { analyzeOnly: true });
  assert.equal(blob, undefined, "listing saves no video");
  assert.deepEqual(analysis.pieces.map(piece => piece.text), ["Hello,", "um", "there.", "", "Again,", "", "friends."]);
  // It crosses from the command to the page as JSON and back.
  const saved = JSON.stringify(analysis);
  workers = [];
  const cut = await run(file, { analysis: JSON.parse(saved), cuts: [[4, 5]] });
  assert.equal(workers.length, 0);
  assert.deepEqual([cut.fillerCuts, cut.pauseCuts, cut.chosenWords], [1, 2, 1]);
  const { frames } = await read(cut.blob);
  for (const gone of [1.2, 2.9, 3.7, 4.9]) assert.ok(!frames.has(Math.round(gone * FPS)), gone + " s is still there");
  for (const kept of [0.4, 2, 6.4]) assert.ok(frames.has(Math.round(kept * FPS)), kept + " s is missing");

  const only = await run(file, { analysis: JSON.parse(saved), cuts: [[0, 0]], removeFillers: false, shortenPauses: false });
  assert.deepEqual([only.fillerCuts, only.pauseCuts, only.chosenWords], [0, 0, 1]);
  const after = (await read(only.blob)).frames;
  assert.ok(!after.has(0.5 * FPS | 0) && after.has(1.2 * FPS) && after.has(3.7 * FPS | 0), "a cut left out of the next call is back");
});

test("a pause that shows something stays in and is counted as held", async () => {
  newShot = true;
  const result = await run(await video(), { removeFillers: false, shortenPauses: true });
  assert.deepEqual([result.pauseCuts, result.held], [1, 1]);
  near(result.removedSec, 0.8);
  assert.ok((await read(result.blob)).frames.has(4.88 * FPS));
});

test("a video with nothing to cut still comes back as a whole MP4", async () => {
  script = answer([word("Hello", 0.2, 0.8), word("there.", 1, 2)]);
  const result = await run(await video(), { removeFillers: true, shortenPauses: true });
  assert.deepEqual([result.fillerCuts, result.pauseCuts, result.held, result.removedSec], [0, 0, 0, 0]);
  assert.equal(result.durationSec, result.originalDurationSec);
  assert.equal((await read(result.blob)).frames.size, 8 * FPS);
});

const fails = async (file, code, message) => {
  await assert.rejects(run(file, { removeFillers: true, shortenPauses: true }), error => {
    assert.equal(error.plain, true);
    assert.equal(error.code, code);
    assert.ok(ERROR_CODES.includes(code));
    assert.match(error.message, message);
    assert.doesNotMatch(error.message, /secret|talk\.mp4/);
    return true;
  });
  assert.ok(workers.every(worker => worker.ended === 1), "no worker is left running");
};

test("a video that can never be saved is refused before the analysis", async () => {
  await fails(new File(["not a video"], "talk.mp4"), "unsupported_format", /could not be opened/);
  await fails(await video({ seconds: 1, pad: 30000 }), "not_supported", /cannot save an MP4/);
  mode = { brokenSound: true };
  await fails(await video({ seconds: 1 }), "decode_failed", /MP4 copy/);
  assert.equal(workers.length, 0);
});

test("the command, the editor and captions take a video at the limit and refuse a longer one", async () => {
  const minutes = n => video({ seconds: n * 60, fps: 0.1, heard: 1 });
  const most = await minutes(MAX_VIDEO_MINUTES), over = await minutes(MAX_VIDEO_MINUTES + 1);
  const refusal = { code: "too_large", message: `This video is over ${MAX_VIDEO_MINUTES} minutes. Trim it, or choose a shorter one.` };
  const ctx = { signal: new AbortController().signal, status() {} };
  await assert.rejects(run(over), refusal);
  await assert.rejects(readSound(media, over, ctx), refusal);
  // Captions that come with their own timings skip reading the sound.
  const captions = file => runCaptions(ctx, [file, new File(["[]"], "words.json")]);
  await assert.rejects(captions(over), refusal);
  assert.equal(workers.length, 0);

  assert.equal((await readSound(media, most, ctx)).length, MAX_VIDEO_MINUTES * 60);
  // Past the length check, each stops at what this file lacks.
  script = answer([]);
  await assert.rejects(run(most), { code: "empty_input" });
  await assert.rejects(captions(most), { code: "unsupported_format" });
});

test("no speech, or nothing but fillers, says so instead of saving", async () => {
  const file = await video({ seconds: 2 });
  script = answer([]);
  await fails(file, "empty_input", /No speech/);
  script = answer([word("um", 0.5, 0.9, { filler: true })]);
  await fails(file, "empty_input", /only filler words/);
});

test("a failed analysis or save gives a message that can be shown", async () => {
  const file = await video({ seconds: 2 });
  const failure = more => worker => worker.onmessage({ data: { failure: { name: "Error", stage: "model_fetch", detail: "secret", ...more } } });
  script = failure({ code: "fetch_failed", message: "Could not download the speech model." });
  await fails(file, "fetch_failed", /download the speech model/);
  script = failure({ code: "session_failed", message: "Reload the page." });
  await fails(file, "session_failed", /^Could not start the speech model\. Try again\.$/);
  script = worker => worker.onerror({ message: "secret" });
  await fails(file, "worker_failed", /Could not load/);
  script = worker => {
    worker.onmessage({ data: { message: { type: "progress", fraction: 0.1 } } });
    worker.onerror({ message: "secret" });
  };
  await fails(file, "worker_crashed", /stopped early/);
  script = answer([word("Hello", 0.2, 0.8)]);
  mode = { brokenSave: true };
  await fails(file, "encode_failed", /save the new video/);
});

test("captions mode validates timings as invalid_input and supports cachedTimings with width/height", async t => {
  const file = await video({ seconds: 2 });
  await assert.rejects(
    run(file, { captions: { style: "mark", color: "#ffdc41", timings: [{ text: "Late", start: 0.1, end: 50 }] } }),
    error => error.plain === true && error.code === "invalid_input" && /ordered timed words/.test(error.message),
  );
  assert.equal(workers.length, 0);

  const prevFetch = globalThis.fetch, prevFontFace = globalThis.FontFace, prevDocument = globalThis.document;
  const prevCanvas = globalThis.OffscreenCanvas;
  t.after(() => {
    globalThis.fetch = prevFetch;
    if (prevFontFace === undefined) delete globalThis.FontFace;
    else globalThis.FontFace = prevFontFace;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    globalThis.OffscreenCanvas = prevCanvas;
  });
  globalThis.fetch = async () => new Response(new Uint8Array([0, 1, 2, 3]));
  globalThis.FontFace = class { async load() { return this; } };
  globalThis.document = { fonts: { add() {} } };
  const painted = [];
  const fakeCtx = canvas => ({
    canvas,
    save() {}, restore() {}, translate() {}, scale() {}, rotate() {}, drawImage() {},
    beginPath() {}, roundRect() {}, fill() {}, strokeText() {}, fillText(text) { painted.push([text, canvas.readback]); },
    measureText: text => ({ width: text.length * 8 }),
    getImageData: () => ({ data: new Uint8ClampedArray(canvas.width * canvas.height * 4) }),
  });
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext(type, options) {
      this.readback = options?.willReadFrequently;
      return fakeCtx(this);
    }
  };

  // Valid cachedTimings skips the speech worker and marks analysisCached: true.
  const cachedWords = [{ text: "Good", start: 0.1, end: 0.5 }, { text: "morning", start: 0.5, end: 1.0 }];
  const cached = await run(file, {
    captions: { style: "mark", color: "#ffdc41", position: "bottom", cachedTimings: cachedWords, returnWords: true },
  });
  assert.equal(workers.length, 0);
  assert.notEqual(mode.acceleration, "prefer-software", "captions keep the default encoder");
  assert.equal(cached.analysisCached, true);
  assert.equal(cached.width, 32);
  assert.equal(cached.height, 32);
  assert.equal(cached.wordCount, 2);
  assert.deepEqual(cached.words, cachedWords);
  assert.deepEqual([...new Set(painted.map(([text]) => text))], ["GOOD", "MORNING"]);
  assert.ok(painted.every(([, readback]) => readback), "draw every word on the readback canvas");

  // Out-of-range cachedTimings is treated as a cache miss and falls back to recognition.
  script = worker => worker.onmessage({ data: { result: { words: cachedWords } } });
  const fresh = await run(file, {
    captions: { style: "mark", color: "#ffdc41", position: "bottom", cachedTimings: [{ text: "Bad", start: 0.1, end: 50 }], returnWords: true },
  });
  assert.equal(workers.length, 1);
  assert.equal(fresh.analysisCached, false);
  assert.equal(fresh.width, 32);
  assert.equal(fresh.height, 32);
  assert.equal(fresh.wordCount, 2);
  assert.equal(fresh.words.length, 2);
});

test("the bundle is one browser module without the page, its reports or Node", async () => {
  const { outputFiles: [{ text }], metafile } = await build({
    entryPoints: ["src/tools/edit-video/agent.js"], absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
    bundle: true, minify: true, write: false, metafile: true, platform: "browser", format: "esm", target: "es2022", logLevel: "error",
  });
  assert.match(text, /new URL\("\.\/worker\.js",import\.meta\.url\)/);
  const own = Object.keys(metafile.inputs).filter(name => !name.includes("node_modules/")).sort();
  assert.deepEqual(own, [...["agent", "caption-paint", "caption-text", "cut-ranges", "cut-short", "cuts", "edits", "media", "scratch", "split-scenes", "support"].map(name => `src/tools/edit-video/${name}.js`), "src/tools/limits.js"]);
  const [bundle] = Object.values(metafile.outputs);
  assert.deepEqual(bundle.exports, ["run"]);
  assert.deepEqual(bundle.imports, []);
});
