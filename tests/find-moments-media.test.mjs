import assert from "node:assert/strict";
import test from "node:test";
import { AudioSample, Conversion, EncodedPacketSink, Input, InputAudioTrack, InputVideoTrack, VideoSample } from "mediabunny";
import { captureFramePng, createWorkerClient, trimMomentClip } from "../src/tools/find-moments/media.js";

test("a cancelled search never starts a worker or forwards late progress", async t => {
  const original = globalThis.Worker;
  t.after(() => {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  let worker, stops = 0;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage() {}
    terminate() { stops++; }
  };
  assert.throws(() => createWorkerClient(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(worker, undefined);

  const controller = new AbortController();
  const progress = [];
  const client = createWorkerClient(controller.signal, data => progress.push(data.fraction));
  const pending = client.call("init");
  const deliver = worker.onmessage;
  deliver({ data: { type: "progress", fraction: 0.1 } });
  controller.abort();
  client.terminate();
  deliver({ data: { type: "progress", fraction: 0.9 } });
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(stops, 1);
  assert.deepEqual(progress, [0.1]);
});

test("a delayed track excludes the picture exactly on the cut, without rounding nearby cuts", async t => {
  const ticks = 12288, first = 29491;
  const track = { getTimeResolution: async () => ticks, getCodec: async () => "vp9" };
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => track);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => first / ticks);
  const cuts = [];
  t.mock.method(Conversion, "init", async ({ trim }) => {
    cuts.push(trim);
    return { isValid: false };
  });
  // The next scene starts at 5.5 seconds. Adding the offset directly
  // can put the end a fraction of a tick after its first frame.
  await trimMomentClip(new Blob(["synthetic"]), 1.5, 5.5);
  await trimMomentClip(new Blob(["synthetic"]), 1.499, 5.499);
  assert.equal(cuts.length, 4); // MP4 and WebM for each interval
  assert.equal(cuts[0].start, (first + 1.5 * ticks) / ticks);
  assert.equal(cuts[0].end, (first + 5.5 * ticks) / ticks);
  assert.equal(cuts[2].start, first / ticks + 1.499);
  assert.equal(cuts[2].end, first / ticks + 5.499);
});

test("an untagged SD clip keeps its playback colors without changing tagged, HD or rotated video", async t => {
  const track = {
    getCodec: async () => "avc", getTimeResolution: async () => 12288,
    getCodedWidth: async () => 320, getCodedHeight: async () => 180,
    getRotation: async () => 0, getColorSpace: async () => ({ fullRange: false }),
  };
  let current, options;
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => current);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => 0);
  t.mock.method(Conversion, "init", async args => {
    options = args;
    return { isValid: false };
  });
  const processor = async overrides => {
    current = { ...track, ...overrides };
    options = null;
    await trimMomentClip(new Blob(["synthetic"]), 1, 2);
    assert.ok(options);
    return options.video?.process;
  };
  const process = await processor();
  assert.equal(typeof process, "function");
  const green = new Uint8Array(24).fill(144, 0, 16).fill(54, 16, 20).fill(34, 20);
  const sample = new VideoSample(green, {
    format: "I420", codedWidth: 4, codedHeight: 4, timestamp: 0.25, duration: 0.04,
    colorSpace: { matrix: "bt709", transfer: "bt709", primaries: "bt709", fullRange: false },
  });
  t.after(() => sample.close());
  const corrected = await process(sample);
  t.after(() => corrected.close());
  assert.equal(corrected.colorSpace.matrix, "smpte170m");
  assert.equal(corrected.timestamp, sample.timestamp);
  assert.equal(corrected.duration, sample.duration);
  const pixels = new Uint8Array(corrected.allocationSize());
  await corrected.copyTo(pixels);
  assert.deepEqual(pixels, green);
  assert.equal(await process(corrected), corrected);
  assert.equal(await processor({ getColorSpace: async () => ({ matrix: "bt709" }) }), undefined);
  assert.equal(await processor({ getCodedWidth: async () => 1280 }), undefined);
  assert.equal(await processor({ getRotation: async () => 90 }), undefined);
});

test("a partial AVC color tag uses the preview matrix only when the conversion disagrees", async t => {
  const display = { matrix: "bt709", primaries: "bt709", transfer: "bt709", fullRange: false };
  const player = {};
  const original = Object.getOwnPropertyDescriptor(globalThis, "VideoFrame");
  let closed = 0;
  globalThis.VideoFrame = class {
    constructor(source) {
      assert.equal(source, player);
      this.colorSpace = display;
    }
    close() { closed++; }
  };
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "VideoFrame", original);
    else delete globalThis.VideoFrame;
  });
  const track = {
    getTimeResolution: async () => 12000, getCodec: async () => "avc", getRotation: async () => 0,
    getCodedWidth: async () => 1280, getCodedHeight: async () => 720,
    getColorSpace: async () => ({ matrix: "bt470bg", fullRange: false }),
  };
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => track);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => 0);
  let options;
  t.mock.method(Conversion, "init", async args => {
    options = args;
    return { isValid: false };
  });
  const trim = () => trimMomentClip(new Blob(["synthetic"]), 1, 2, undefined, player);
  await trim();
  assert.equal(typeof options.video?.process, "function");
  assert.ok(closed > 0);
  const data = new Uint8Array(24).fill(91);
  const sample = new VideoSample(data, {
    format: "NV12", codedWidth: 4, codedHeight: 4, timestamp: 1.25, duration: 0.04,
    colorSpace: { ...display, matrix: "bt470bg" },
  });
  t.after(() => sample.close());
  const result = await options.video.process(sample);
  t.after(() => result.close());
  assert.equal(result.colorSpace.matrix, display.matrix);
  assert.equal(result.timestamp, sample.timestamp);
  const copy = new Uint8Array(result.allocationSize());
  await result.copyTo(copy);
  assert.deepEqual(copy, data);
  assert.equal(await options.video.process(result), result);

  const snapshots = closed;
  track.getColorSpace = async () => ({ ...display, matrix: "bt470bg", primaries: "bt470bg" });
  await trim();
  assert.equal(options.video, undefined);
  assert.equal(closed, snapshots);
});

test("copying a whole recording cannot restore frames hidden by an earlier edit", async t => {
  const video = { getTimeResolution: async () => 12288, getCodec: async () => "vp9" };
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => video);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  let first = -1.5;
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => first);
  t.mock.method(Input.prototype, "computeDuration", async () => 6);
  const copies = [];
  t.mock.method(Conversion, "init", async ({ copy }) => {
    copies.push(copy !== false);
    return { isValid: false };
  });
  const file = new Blob(["synthetic"]);
  await trimMomentClip(file, 0, 6); // The file still contains 1.5 s before zero.
  first = 0;
  await trimMomentClip(file, 0, 5.999);
  await trimMomentClip(file, 0, 6);
  assert.deepEqual(copies, [false, false, false, false, true, true]); // MP4 then WebM.
});

test("a saved frame waits for a seek to land, and gives the time of the picture it drew", async t => {
  const drawn = [];
  const before = globalThis.document;
  t.after(() => { globalThis.document = before; });
  globalThis.document = { createElement: () => ({
    getContext: () => ({ drawImage: video => drawn.push(video.currentTime) }),
    toBlob: done => done(new Blob(["png"])),
  }) };
  const player = Object.assign(new EventTarget(), { seeking: true, currentTime: 3, readyState: 4, videoWidth: 640, videoHeight: 360 });
  const saving = captureFramePng(player);
  // The line is still being dragged: the first seek ends inside the next one.
  player.dispatchEvent(new Event("seeked"));
  await Promise.resolve();
  assert.deepEqual(drawn, []);
  Object.assign(player, { seeking: false, currentTime: 9 });
  player.dispatchEvent(new Event("seeked"));
  assert.equal((await saving).time, 9);
  assert.deepEqual(drawn, [9]);

  player.seeking = true;
  const stop = new AbortController(), abandoned = captureFramePng(player, stop.signal);
  stop.abort();
  await assert.rejects(abandoned, { name: "AbortError" });
  await assert.rejects(captureFramePng(Object.assign(player, { seeking: false, readyState: 1 })), /No picture/);
  assert.deepEqual(drawn, [9]);
});

test("a clip that starts on a held picture never takes in the picture before it, and keeps its first sound", async t => {
  const start = 2.17, shown = 0.167;
  const track = Object.assign(Object.create(InputVideoTrack.prototype), { getTimeResolution: async () => 1000, getCodec: async () => "vp9" });
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => track);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => 0);
  t.mock.method(Input.prototype, "computeDuration", async () => 9);
  t.mock.method(EncodedPacketSink.prototype, "getPacket", async time => time < 3.3 ? { timestamp: shown, duration: 0.033 } : { timestamp: 3.3, duration: 0.033 });
  let options;
  t.mock.method(Conversion, "init", async given => { options = given; return { isValid: false }; });
  await trimMomentClip(new Blob(["synthetic"]), start, 5);
  assert.ok(options.trim.start > shown + 0.0001 && options.trim.start < shown + 0.001, "just inside it: " + options.trim.start);
  assert.equal(options.trim.end, 5);

  const late = start - options.trim.start, sound = at => options.audio.process(new AudioSample({
    data: Float32Array.from({ length: 960 }, (_, i) => i), format: "f32", numberOfChannels: 1, sampleRate: 48000, timestamp: at,
  }));
  assert.equal(sound(late - 0.02), null, "all of it is from before the clip");
  const first = sound(late - 0.005), data = new Float32Array(720);
  assert.deepEqual([first.numberOfFrames, first.timestamp], [720, 0]);
  first.copyTo(data, { planeIndex: 0, format: "f32" });
  assert.deepEqual([data[0], data.at(-1)], [240, 959]);
  assert.ok(Math.abs(sound(late + 1).timestamp - 1) < 1e-9);
});

test("a picture that stays on in a clip is written again every quarter second, evenly, up to the next one", async t => {
  const times = [0, 2, 6.1, 6.4], track = Object.assign(Object.create(InputVideoTrack.prototype), { getTimeResolution: async () => 1000, getCodec: async () => "vp9" });
  const packets = times.map(timestamp => ({ timestamp, duration: 0.033 }));
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => track);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => null);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => 0);
  t.mock.method(Input.prototype, "computeDuration", async () => 9);
  t.mock.method(EncodedPacketSink.prototype, "getPacket", async time => packets.findLast(packet => packet.timestamp <= time));
  t.mock.method(EncodedPacketSink.prototype, "packets", async function* (first) { yield* packets.slice(packets.indexOf(first)); });
  let options;
  t.mock.method(Conversion, "init", async given => { options = given; return { isValid: false }; });
  const written = async (from, to) => {
    await trimMomentClip(new Blob(["synthetic"]), from, to);
    const out = [];
    for (const { timestamp } of packets.filter(packet => packet.timestamp > from - 2 && packet.timestamp < to)) {
      const pictures = options.video.process(new VideoSample(new Uint8Array(24), {
        format: "NV12", codedWidth: 4, codedHeight: 4, timestamp: Math.max(0, timestamp - options.trim.start), duration: 0.033,
      }));
      out.push(...pictures.map(picture => [picture.timestamp, picture.duration]));
      pictures.forEach(picture => picture.close());
    }
    return out;
  };
  const clip = await written(1, 8), at = clip.map(([time]) => time), waits = at.map((time, i) => (at[i + 1] ?? 7) - time);
  for (const time of [0, 1, 5.1, 5.4]) assert.ok(at.some(other => Math.abs(other - time) < 0.001), `${time} in ${at}`);
  assert.ok(waits.every(wait => wait > 0.14 && wait < 0.26), "waits " + waits);
  // Steady up to the cut: no short step that would bring the next picture early.
  assert.ok(waits.slice(4, 21).every(wait => Math.abs(wait - waits[4]) < 0.001), "waits " + waits);
  assert.ok(Math.abs(clip.at(-1)[0] + clip.at(-1)[1] - 7) < 0.001, "the last one lasts to the end");

  // Nothing is repeated, or even read again, when no picture stays on for long.
  packets.splice(0, 9, ...Array.from({ length: 90 }, (_, i) => ({ timestamp: i / 10, duration: 0.1 })));
  await trimMomentClip(new Blob(["synthetic"]), 1, 8);
  assert.equal(options.video, undefined);
});

test("held pictures keep delayed AAC packets only when they fit the cut", async t => {
  const video = Object.assign(Object.create(InputVideoTrack.prototype), {
    getTimeResolution: async () => 12288, getCodec: async () => "avc",
    computeDuration: async () => 4 + 1 / 24, getRotation: async () => 0, getColorSpace: async () => ({ transfer: "bt709" }),
  });
  const audio = Object.assign(Object.create(InputAudioTrack.prototype), {
    getCodec: async () => "aac", getFirstTimestamp: async () => 154976 / 48000,
  });
  t.mock.method(Input.prototype, "getPrimaryVideoTrack", async () => video);
  t.mock.method(Input.prototype, "getPrimaryAudioTrack", async () => audio);
  t.mock.method(Input.prototype, "getFirstTimestamp", async () => 0);
  t.mock.method(Input.prototype, "computeDuration", async () => 6);
  t.mock.method(EncodedPacketSink.prototype, "getPacket", async function (time) {
    if (this._track === audio) {
      const index = Math.floor((time * 48000 - 154976) / 1024);
      return index < 0 ? null : { timestamp: (154976 + index * 1024) / 48000, duration: 1024 / 48000 };
    }
    return time >= 4 ? { timestamp: 4, duration: 1 / 24 } : { timestamp: 2 * Math.floor(time / 2), duration: 2 };
  });
  const attempts = [];
  t.mock.method(Conversion, "init", async options => { attempts.push(options); return { isValid: false }; });
  for (const [start, end] of [[1, 5], [0, 6], [1, 5.01], [3.5, 5]]) {
    await trimMomentClip(new Blob(["synthetic"]), start, end);
  }
  assert.deepEqual(attempts.map(o => o.copy), [{ boundaryPolicy: "shrink" }, false, {}, {}, false, false, false, false]);
  for (const options of attempts) assert.equal(typeof options.video.process, "function");
});
