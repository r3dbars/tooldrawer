// The vertical picture, drawn on a small software canvas so the tests see pixels
// and not just calls. Reading runs on real MP4 files with stand-in codecs. Saving
// needs a browser's own encoder and is not covered here.
import test from "node:test";
import assert from "node:assert/strict";
import {
  AudioSample, BufferTarget, CustomAudioDecoder, CustomAudioEncoder, CustomVideoDecoder, CustomVideoEncoder, EncodedAudioPacketSource, EncodedPacket,
  EncodedVideoPacketSource, Mp4OutputFormat, Output, VideoSample, registerDecoder, registerEncoder,
} from "mediabunny";
import { MAX_REFRAME_MINUTES, canReframeVideo } from "../src/tools/reframe-video/support.js";
import { createScratch, drawRegion, guideTransform, paintFrame, paintGuide } from "../src/tools/reframe-video/compositor.js";
import { cellStats, checkSaved, joinRanges, openVideo, outputSize, readAudioPcm, readFaceCrops, readPass1, ticker } from "../src/tools/reframe-video/media.js";

// ---- A canvas ----
const colorOf = style => style[0] === "#" ? [1, 3, 5].map(i => parseInt(style.slice(i, i + 2), 16)).concat(1) : [...style.match(/[\d.]+/g).map(Number), 1].slice(0, 4);
class Canvas {
  constructor(width, height) {
    Object.assign(this, { width, height, data: new Uint8ClampedArray(width * height * 4), clips: [], box: null, calls: [], labels: [], strokes: [] });
  }
  getContext() { return this; }
  get canvas() { return this; }
  save() { this.clips.push(this.box); }
  restore() { this.box = this.clips.pop(); }
  beginPath() {}
  rect(x, y, w, h) { this.pending = { x, y, w, h }; }
  clip() { this.box = this.pending; }
  setLineDash(dash) { this.dash = dash; }
  strokeRect(x, y, w, h) { this.strokes.push({ x, y, w, h, color: this.strokeStyle, dashed: this.dash.length > 0, width: this.lineWidth }); }
  measureText(text) { return { width: text.length * 7 }; }
  fillText(text, x, y) { this.labels.push({ text, x, y }); }
  paint(x, y, w, h, color) {
    const c = this.box ?? { x: 0, y: 0, w: this.width, h: this.height };
    for (let py = Math.max(0, Math.floor(Math.max(y, c.y))); py < Math.min(this.height, y + h, c.y + c.h); py++) for (let px = Math.max(0, Math.floor(Math.max(x, c.x))); px < Math.min(this.width, x + w, c.x + c.w); px++) {
      const [mx, my] = [px + 0.5, py + 0.5];
      if (mx < Math.max(x, c.x) || my < Math.max(y, c.y) || mx >= Math.min(x + w, c.x + c.w) || my >= Math.min(y + h, c.y + c.h)) continue;
      const [r, g, b, a = 1] = color((mx - x) / w, (my - y) / h), i = (py * this.width + px) * 4;
      [r, g, b].forEach((v, k) => { this.data[i + k] = v * a + this.data[i + k] * (1 - a); });
      this.data[i + 3] = 255;
    }
  }
  fillRect(x, y, w, h) { const color = colorOf(this.fillStyle); this.paint(x, y, w, h, () => color); }
  drawImage(source, ...at) {
    this.calls.push(at);
    assert.equal(at.length, 4, "never draw with a source box");
    this.paint(...at, (u, v) => source.color(u, v));
  }
  color(u, v) { return this.at(Math.min(this.width - 1, Math.floor(u * this.width)), Math.min(this.height - 1, Math.floor(v * this.height))); }
  at(x, y) { return [...this.data.subarray((y * this.width + x) * 4, (y * this.width + x) * 4 + 3)]; }
  getImageData(x, y, w, h) {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) data.set(this.data.subarray(((y + row) * this.width + x) * 4, ((y + row) * this.width + x + w) * 4), row * w * 4);
    return { data };
  }
}
globalThis.OffscreenCanvas = Canvas;
const near = (actual, expected, slack, what) => [actual].flat().forEach((v, i) => assert.ok(Math.abs(v - [expected].flat()[i]) <= slack, `${what}: ${actual} is not within ${slack} of ${expected}`));

// Red is how far across the source a pixel came from, green how far down.
const W = 1920, H = 1080, ramp = (u, v) => [u * 255, v * 255, 0];
const element = { color: ramp, videoWidth: W, videoHeight: H };
const sample = { displayWidth: W, displayHeight: H, draw: (ctx, ...at) => ctx.drawImage({ color: ramp }, ...at) };
const from = (x, y) => [x / W * 255, y / H * 255];
const crop = (x, y, w, h, dst) => ({ kind: "crop", src: { x, y, w, h }, dst });
const cam = (layout, views, more) => ({ layout, width: W, height: H, outW: 1080, outH: 1920, views, ...more });
const tall = { x: 0, y: 0, w: 1080, h: 1920 };
const LAYOUTS = {
  single: cam("single", [crop(1056.25, 0, 607.5, 1080, tall)]),
  split: cam("split", [crop(100, 40, 1000, 887, { x: 0, y: 0, w: 1080, h: 958 }), crop(900, 100, 1000, 887, { x: 0, y: 962, w: 1080, h: 958 })], { divider: 4 }),
  fit: cam("fit", [{ kind: "contain", src: { x: 0, y: 0, w: W, h: H }, dst: tall }], { backdrop: "blur" }),
  slides: cam("slides", [{ kind: "contain", src: { x: 0, y: 0, w: W, h: H }, dst: { x: 0, y: 0, w: 1080, h: 1248 } }, crop(1500, 800, 400, 249, { x: 0, y: 1248, w: 1080, h: 672 })], { backdrop: "blur" }),
  whole: { ...cam("whole", [crop(0, 0, 1080, 1920, tall)]), width: 1080, height: 1920 },
};
const paint = (plan, w, h, source = sample) => {
  const ctx = new Canvas(w, h);
  paintFrame(ctx, source, plan, w, h, createScratch());
  return ctx;
};

test("only what the file needs is asked of the browser", () => {
  const all = { VideoDecoder: class {}, VideoEncoder: class {}, OffscreenCanvas: class {} };
  assert.equal(canReframeVideo(all), true, "no sound codec is needed");
  for (const name of Object.keys(all)) assert.equal(canReframeVideo({ ...all, [name]: undefined }), false, name);
  assert.equal(MAX_REFRAME_MINUTES, 30);
});

test("a region is the whole picture, scaled and clipped, never a source box", () => {
  for (const source of [element, sample]) {
    const ctx = new Canvas(200, 200), src = { x: 960, y: 270, w: 480, h: 540 }, dst = { x: 20, y: 30, w: 120, h: 135 };
    drawRegion(ctx, source, src, dst, W, H);
    assert.deepEqual(ctx.calls, [[20 - 960 / 4, 30 - 270 / 4, W / 4, H / 4]]);
    // Undoing the scale at the corners of the clip gives back the source box.
    near(ctx.at(20, 30).slice(0, 2), from(960 + 2, 270 + 2), 1, "top left");
    near(ctx.at(139, 164).slice(0, 2), from(1440 - 2, 810 - 2), 1, "bottom right");
    for (const [x, y] of [[19, 30], [20, 29], [140, 164], [139, 165]]) assert.deepEqual(ctx.at(x, y), [0, 0, 0], "nothing outside the clip");
    assert.equal(ctx.clips.length, 0);
    assert.equal(ctx.box, null, "the clip does not leak");
  }
});

test("a crop that reaches past the picture leaves the outside alone", () => {
  const ctx = new Canvas(100, 100);
  ctx.fillStyle = "rgb(110,110,110)";
  ctx.fillRect(0, 0, 100, 100);
  drawRegion(ctx, sample, { x: -100, y: -100, w: 200, h: 200 }, { x: 0, y: 0, w: 100, h: 100 }, W, H);
  assert.deepEqual(ctx.at(49, 49), [110, 110, 110]);
  near(ctx.at(50, 50).slice(0, 2), [0, 0], 1, "the picture starts at its own corner");
});

test("single and whole fill the frame with their crop", () => {
  const single = paint(LAYOUTS.single, 270, 480);
  near(single.at(0, 0).slice(0, 2), from(1056.25, 0), 1.5, "left edge");
  near(single.at(269, 479).slice(0, 2), from(1663.75, 1080), 1.5, "right edge");
  const whole = paint(LAYOUTS.whole, 270, 480);
  near(whole.at(269, 479).slice(0, 2), [255, 255], 1.5, "whole picture");
});

test("split shows both people with a dark line between them", () => {
  const ctx = paint(LAYOUTS.split, 1080, 1920);
  near(ctx.at(0, 0).slice(0, 2), from(100, 40), 1, "top person");
  near(ctx.at(0, 962).slice(0, 2), from(900, 100), 1, "bottom person");
  for (const y of [958, 961]) assert.deepEqual(ctx.at(540, y), [13, 13, 15]);
  assert.notDeepEqual(ctx.at(540, 957), [13, 13, 15]);
  assert.notDeepEqual(ctx.at(540, 962), [13, 13, 15]);
});

test("fit keeps the whole picture over a dimmed backdrop", () => {
  const ctx = paint(LAYOUTS.fit, 540, 960), top = 960 / 2 - 540 * 9 / 32;
  near(ctx.at(0, Math.ceil(top) + 1).slice(0, 2), [0, 0], 3, "top left of the source is in view");
  near(ctx.at(539, Math.floor(960 - top) - 2).slice(0, 2), [255, 255], 3, "and so is the bottom right");
  // The backdrop is the middle of the picture at 60% brightness.
  near(ctx.at(270, 5).slice(0, 2), [127 * 0.6, 0], 6, "backdrop");
  near(ctx.at(270, 954).slice(0, 2), [127 * 0.6, 255 * 0.6], 6, "backdrop");
});

test("slides keep every word above the speaker", () => {
  const ctx = paint(LAYOUTS.slides, 1080, 1920), top = (1248 - 607.5) / 2;
  near(ctx.at(0, Math.ceil(top) + 1).slice(0, 2), [0, 0], 2, "slide left");
  near(ctx.at(1079, Math.floor(1248 - top) - 2).slice(0, 2), [255, 255], 2, "slide right");
  near(ctx.at(540, 10)[0], 127 * 0.6, 6, "backdrop above");
  near(ctx.at(0, 1260).slice(0, 2), from(1500, 804), 2, "speaker");
  for (const y of [1246, 1249]) assert.deepEqual(ctx.at(540, y), [13, 13, 15], "line over the join");
  assert.notDeepEqual(ctx.at(540, 1250), [13, 13, 15]);
});

test("preview and export frame every layout alike, from an element or a decoded frame", () => {
  for (const [name, plan] of Object.entries(LAYOUTS)) {
    const big = paint(plan, 1080, 1920), small = paint(plan, 540, 960, element);
    let worst = 0;
    for (let y = 4; y < 960; y += 7) for (let x = 3; x < 540; x += 11) {
      // A line or an edge may land half a preview pixel away.
      const near = [0, 1, -1].map(d => Math.max(...small.at(x, Math.min(959, Math.max(0, y + d))).map((v, k) => Math.abs(v - big.at(2 * x, 2 * y)[k]))));
      worst = Math.max(worst, Math.min(...near));
    }
    assert.ok(worst <= 3, `${name} differs by ${worst}`);
  }
});

test("the framing guide maps taps to the source and back", () => {
  const wide = guideTransform(W, H, 960, 600);
  assert.deepEqual([wide.x, wide.y, wide.w, wide.h, wide.scale], [0, 30, 960, 540, 0.5]);
  assert.deepEqual(wide.toCanvas({ x: 100, y: 200, w: 300, h: 400 }), { x: 50, y: 130, w: 150, h: 200 });
  assert.deepEqual(wide.toSource(50, 130), { x: 100, y: 200, inside: true });
  assert.equal(wide.toSource(50, 29).inside, false, "the bars are not the picture");
  const boxy = guideTransform(1440, 1080, 960, 540);
  assert.deepEqual([boxy.x, boxy.y, boxy.w, boxy.h], [120, 0, 720, 540]);
});

test("the framing guide dims what is left out and outlines what is kept", () => {
  const ctx = new Canvas(960, 540), faces = [{ trackId: "a", box: { x: 1200, y: 200, w: 200, h: 260 } }, { trackId: "b", box: { x: 300, y: 200, w: 200, h: 260 } }];
  const place = paintGuide(ctx, sample, LAYOUTS.single, faces, 960, 540, { selectedTrackId: "a" });
  assert.equal(place.scale, 0.5);
  near(ctx.at(700, 300).slice(0, 2), from(1401, 601), 1, "inside the crop is untouched");
  near(ctx.at(200, 300).slice(0, 2), from(401, 601).map(v => v * 0.45), 2, "outside is dimmed");
  const gold = ctx.strokes.filter(s => s.color === "#f5cc58");
  assert.deepEqual(gold.map(s => s.dashed), [false, false], "the chosen face and the crop");
  near(gold[1].x - gold[1].width / 2, 1056.25 / 2, 0.01, "crop border");
  const dark = ctx.strokes.at(-2);
  near(dark.x - dark.width / 2, 1056.25 / 2 - 1, 0.01, "one dark pixel outside the gold");
  assert.equal(ctx.strokes.filter(s => s.color === "#ffffff" && s.dashed).length, 1, "the other face is dashed");
  assert.equal(ctx.labels.length, 0);

  const split = new Canvas(960, 540);
  paintGuide(split, sample, LAYOUTS.split, faces, 960, 540, { selectedTrackIds: ["a", "b"], activePanel: 0 });
  assert.deepEqual(split.labels.map(l => l.text), ["Top", "Bottom"]);
  assert.equal(split.strokes.filter(s => s.color === "#f5cc58" && !s.dashed).length, 3, "both split faces and the active crop are solid gold");
  near(split.at(500, 200).slice(0, 2), from(1001, 401), 1, "where crops overlap stays bright");
});

// ---- Files ----
const RATE = 48000, FPS = 30, BLOCK = 1024;
const AVCC = Uint8Array.from(Buffer.from("0142c00affe100156742c00ad9096c0440000003004000000c83c4899201000568cb83cb20", "hex"));
// Mediabunny remembers each answer about a codec, so a test that takes one away also
// asks about a different shape of sound or picture.
let can = {}, open = 0;
test.beforeEach(() => { can = { avc: true, vp9: true, aac: true, opus: true, channels: 2, hear: ["aac", "mp3", "opus"] }; });
registerDecoder(class extends CustomVideoDecoder {
  static supports(codec) { return codec === "avc"; }
  init() {}
  decode(packet) {
    const out = new VideoSample(new Uint8Array(32 * 32 * 4), { format: "RGBA", codedWidth: 32, codedHeight: 32, timestamp: packet.timestamp, duration: packet.duration });
    const close = out.close.bind(out);
    let closed = false;
    open++;
    out.close = () => {
      if (!closed) open--;
      closed = true;
      close();
    };
    this.onSample(out);
  }
  flush() {}
  close() {}
});
registerDecoder(class extends CustomAudioDecoder {
  static supports(codec) { return can.hear.includes(codec); }
  init() {}
  decode(packet) {
    this.onSample(new AudioSample({ data: new Float32Array(can.channels * BLOCK).fill(0.5), format: "f32-planar", numberOfChannels: can.channels, sampleRate: RATE, timestamp: packet.timestamp }));
  }
  flush() {}
  close() {}
});
registerEncoder(class extends CustomVideoEncoder {
  static supports(codec, config) { return !!can[codec] && config.width <= (can.widest ?? 1080); }
  init() {}
  encode() {}
  flush() {}
  close() {}
});
registerEncoder(class extends CustomAudioEncoder {
  static supports(codec) { return !!can[codec]; }
  init() {}
  encode() {}
  flush() {}
  close() {}
});
// Blue tells which frame it was.
VideoSample.prototype.draw = function (ctx, ...at) {
  const blue = Math.round(this.timestamp * FPS) % 256;
  ctx.drawImage({ color: (u, v) => [u * 255, v * 255, blue] }, ...at);
};
async function movie({ width = W, height = H, seconds = 2, sound = "aac", heard = seconds, fps = FPS, scale = 1 } = {}) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const pictures = new EncodedVideoPacketSource("avc"), sounds = sound && new EncodedAudioPacketSource(sound);
  output.addVideoTrack(pictures);
  if (sound) output.addAudioTrack(sounds);
  await output.start();
  for (let i = 0; i < seconds * fps; i++) {
    const data = Uint8Array.of(0, 0, 0, 4, i % fps ? 0x41 : 0x65, 128, 128, 128);
    await pictures.add(new EncodedPacket(data, i % fps ? "delta" : "key", i / fps * scale, scale / fps), { decoderConfig: { codec: "avc1.42c00a", codedWidth: width, codedHeight: height, description: AVCC } });
  }
  const config = { codec: { aac: "mp4a.40.2", mp3: "mp3", opus: "opus", "ac3": "ac-3" }[sound], numberOfChannels: 2, sampleRate: RATE, ...sound === "aac" && { description: Uint8Array.of(0x11, 0x90) } };
  // A valid AC-3 frame header, since the MP4 writer reads it.
  const data = sound === "ac3" ? Uint8Array.of(0x0b, 0x77, 0, 0, 0x14, 0x40, 0x43, 0xe0, ...new Uint8Array(120)) : new Uint8Array(64);
  if (sound) for (let n = 0; n * BLOCK / RATE < heard; n++) await sounds.add(new EncodedPacket(data, "key", n * BLOCK / RATE, BLOCK / RATE), { decoderConfig: config });
  await output.finalize();
  return new Blob([output.target.buffer]);
}
const opened = async (options, more) => {
  const result = await openVideo(await movie(options), more);
  result.input.dispose();
  return result;
};

test("AAC is copied, whether or not this browser can hear or make it", async () => {
  const wide = await opened();
  assert.deepEqual([wide.width, wide.height, wide.format.mp4, wide.format.width, wide.format.height], [W, H, true, 1080, 1920]);
  assert.deepEqual(wide.format.audio, { kind: "copy", codec: "aac" });
  assert.equal(wide.audio, wide.sound);
  can.aac = false;
  can.hear = [];
  const deaf = await opened();
  assert.equal(deaf.audio, null);
  assert.ok(deaf.sound);
  assert.equal(deaf.format.audio.kind, "copy");
});

test("a silent video saves without any sound codec", async () => {
  can.aac = can.opus = false;
  const { audio, sound, format } = await opened({ sound: null });
  assert.deepEqual([audio, sound, format.mp4, format.audio.kind], [null, null, true, "none"]);
});

test("MP3 is encoded again, never copied into MP4", async () => {
  const { format } = await opened({ sound: "mp3" });
  assert.deepEqual([format.mp4, format.audio.kind, format.audio.codec, format.audio.rate, format.audio.channels], [true, "encode", "aac", RATE, 2]);
  can.aac = false;
  can.channels = 1;
  const webm = (await opened({ sound: "mp3" })).format;
  assert.deepEqual([webm.mp4, webm.video, webm.audio.codec], [false, "vp9", "opus"]);
  can.hear = [];
  await assert.rejects(opened({ sound: "mp3" }), { plain: true, code: "not_supported" });
});

test("sound nobody here can hear is kept as it is", async () => {
  const { audio, sound, format } = await opened({ sound: "ac3" });
  assert.equal(audio, null);
  assert.ok(sound);
  assert.deepEqual([format.mp4, format.audio], [true, { kind: "copy", codec: "ac3" }]);
});

test("the size follows the original, the choice and what the encoder can take", async () => {
  assert.equal((await opened({ width: 1280, height: 720 })).format.width, 720);
  assert.equal((await opened({}, { size: 720 })).format.height, 1280);
  can.widest = 720;
  assert.equal((await opened({ fps: 50 })).format.width, 720);
  can.avc = false;
  can.vp9 = false;
  await assert.rejects(opened({ width: 3840, height: 2160, fps: 40 }), { plain: true, code: "not_supported" });
  const base = { width: W, height: H, fps: 30, codec: "avc", bitrate: 20e6 };
  assert.deepEqual(outputSize(base), { width: 1080, height: 1920, bitrate: 8087040 });
  assert.equal(outputSize({ ...base, fps: 60 }).bitrate, 12130560);
  assert.equal(outputSize({ ...base, bitrate: 4e6 }).bitrate, 6e6, "not far above the original");
  assert.equal(outputSize({ ...base, bitrate: 1e6 }).bitrate, 3234816, "but never starved");
});

test("videos that cannot be reframed are refused in plain words", async () => {
  await assert.rejects(opened({ width: 1080, height: 1920 }), { plain: true, code: "unsupported_format", message: "This video is already vertical. Choose a wide one." });
  await assert.rejects(opened({ seconds: 4, scale: 460, sound: null }), { plain: true, code: "too_large" });
  await assert.rejects(openVideo(new Blob(["not a video"])), { plain: true, code: "unsupported_format" });
});

test("a saved file is held to its size, length and sound", async () => {
  const blob = await movie({ heard: 1 }), right = { width: W, height: H, hasAudio: true, audioEnd: 1 };
  await checkSaved(blob, 2, right);
  for (const [length, wrong] of [[3, {}], [2, { width: 1080 }], [2, { hasAudio: false }], [2, { audioEnd: 2 }]])
    await assert.rejects(checkSaved(blob, length, { ...right, ...wrong }), { plain: true, code: "encode_failed" });
});

test("sampling follows the clock at any frame rate", () => {
  const taken = (rate, fps) => { const due = ticker(fps); return Array.from({ length: rate * 4 }, (_, i) => i / rate).filter(due).length; };
  assert.deepEqual([24, 25, 30, 50, 60].map(rate => taken(rate, 25)), [96, 100, 100, 100, 100]);
  assert.deepEqual([24, 25, 29.97, 60].map(rate => taken(Math.round(rate), 5)), [20, 20, 20, 20]);
});

test("the first pass hands over scene batches and detector frames with their own times", async () => {
  const { input, video, width, height, length } = await openVideo(await movie({ sound: null })), batches = [], looks = [], told = [];
  await readPass1(video, {
    width, height, length, cells: true, onProgress: f => told.push(f),
    onSceneBatch: async (rgba, times, count) => batches.push({ rgba, times, count }),
    onDetectFrame: async (rgba, w, h, at, cells) => looks.push({ size: [rgba.length, w, h], blue: rgba[2], at, cells }),
  });
  assert.deepEqual(batches.map(b => b.count), [25, 25, 10]);
  assert.equal(batches[0].rgba.length, 2500 * 100 * 4);
  for (const { rgba, times } of batches) times.forEach((at, i) => {
    const p = i * 100 * 4;
    assert.equal(rgba[p + 2], Math.round(at * FPS), "the picture and its time belong together");
    assert.ok(rgba[p] < 3 && rgba[p + 99 * 4] > 250, "each holds the whole width");
  });
  assert.equal(looks.length, 10);
  assert.deepEqual(looks[0].size, [640 * 360 * 4, 640, 360]);
  looks.forEach(({ at, blue }) => assert.equal(blue, Math.round(at * FPS)));
  assert.equal(looks[3].cells.change.length, 144);
  assert.equal(told.at(-1), 1);
  assert.equal(open, 0, "every frame was released");

  const reason = new Error("Changed my mind"), stop = new AbortController();
  await assert.rejects(readPass1(video, { width, height, length, signal: stop.signal, onSceneBatch: () => stop.abort(reason) }), error => error === reason);
  const broken = new Error("The model failed");
  await assert.rejects(readPass1(video, { width, height, length, onDetectFrame: () => { throw broken; } }), error => error === broken);
  assert.equal(open, 0, "also after a stop or a failure");
  input.dispose();
});

test("flat, textured and moving cells are told apart", () => {
  const rgba = new Uint8ClampedArray(640 * 360 * 4).fill(200), first = cellStats(rgba);
  assert.ok(first.luma.every(v => v === 200) && first.spread.every(v => v === 0) && first.edges.every(v => v === 0));
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) rgba.fill(x % 8 < 4 ? 0 : 255, (y * 640 + x) * 4, (y * 640 + x) * 4 + 3);
  const next = cellStats(rgba, first.luma);
  assert.ok(next.change[0] > 50 && next.spread[0] > 50 && next.edges[0] > 0.3);
  assert.deepEqual([next.change[5], next.spread[5], next.edges[5]], [0, 0, 0]);
});

test("the second pass cuts faces on an even clock, in windows that stay small", async () => {
  const { input, video, width, height } = await openVideo(await movie({ seconds: 6, sound: null })), windows = [];
  const face = { x: 900, y: 400, w: 100, h: 200 }, edge = { x: -50, y: 0, w: 200, h: 200 };
  const tracks = [{ trackId: "a", boxAt: () => face }, { trackId: "b", boxAt: at => at < 3.5 ? edge : null }];
  await readFaceCrops(video, [{ shotId: 2, start: 3, end: 5, tracks }, { shotId: 1, start: 0.5, end: 1.5, tracks: tracks.slice(0, 1) }], { width, height, onWindow: async w => windows.push(w) });
  assert.deepEqual(windows.map(w => [w.shotId, w.startFrame, w.frames]), [[1, 13, 25], [2, 75, 50]]);
  const [a, b] = windows[1].trackCrops, SIZE = 112 * 112;
  assert.equal(a.crops.length, 50 * SIZE);
  // 0.7 of the longer side, centered a fifth of it below the middle of the face.
  const pixel = (track, frame, x, y) => track.crops[frame * SIZE + y * 112 + x], gray = (x, y, t) => 0.299 * x / W * 255 + 0.587 * y / H * 255 + 0.114 * Math.floor(t * FPS + 1e-6);
  for (const [f, x, y] of [[0, 0, 0], [0, 111, 111], [30, 56, 56], [49, 111, 0]])
    near(pixel(a, f, x, y), gray(950 - 70 + (x + 0.5) * 1.25, 540 - 70 + (y + 0.5) * 1.25, (75 + f) / 25), 1.6, `pixel ${x},${y} of frame ${f}`);
  assert.equal(pixel(b, 0, 0, 60), 110, "gray outside the picture");
  assert.notEqual(pixel(b, 0, 111, 60), 110);
  assert.deepEqual([b.present[0], b.present[12], b.present[13], b.present[49]], [1, 1, 0, 0]);
  assert.ok(b.crops.subarray(13 * SIZE).every(v => v === 110), "gray while the face is lost");
  assert.equal(open, 0);
  input.dispose();

  const long = await openVideo(await movie({ seconds: 25, fps: 5, sound: null })), sizes = [];
  await readFaceCrops(long.video, [{ shotId: 1, start: 0, end: 25, tracks }], { width, height, onWindow: async w => sizes.push([w.startFrame, w.frames]) });
  assert.deepEqual(sizes, [[0, 500], [500, 125]], "20 seconds at most, and a slow file still fills every tick");
  long.input.dispose();
});

test("shots close together are read in one go", () => {
  const runs = joinRanges([{ start: 20, end: 22 }, { start: 0, end: 3 }, { start: 4.5, end: 6 }]);
  assert.deepEqual(runs.map(r => [r.start, r.end, r.ranges.length]), [[0, 6, 2], [20, 22, 1]]);
});

test("the sound comes back on the 16-bit scale, or as null when there is none", async () => {
  const { input, audio, length } = await openVideo(await movie());
  const { pcm, sampleRate } = await readAudioPcm(audio, length);
  assert.equal(sampleRate, 16000);
  assert.ok(pcm instanceof Int16Array && pcm.length === Math.ceil(length * 16000));
  near(pcm[8000], 16384, 20, "half of full scale");
  input.dispose();
  assert.equal(await readAudioPcm(null, 2), null);
});
