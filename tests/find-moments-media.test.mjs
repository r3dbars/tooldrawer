import assert from "node:assert/strict";
import test from "node:test";
import { Conversion, Input, VideoSample } from "mediabunny";
import { trimMomentClip } from "../src/tools/find-moments/media.js";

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
