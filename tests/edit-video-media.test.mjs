// Reading and saving in Edit Video, on the numbered videos of numbered-video.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { Input, Output, VideoSample } from "mediabunny";
import { clearSaved, exportVideo, lookTimes, openVideo, planReads, protectScenes, sceneChanges, speech } from "../src/tools/edit-video/media.js";
import { FPS, NumberedCanvas, RATE, drawNumber, fake, privateStorage, read, resetFake, settle, video } from "./numbered-video.mjs";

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
test.beforeEach(resetFake);

test("fractional sample boundaries preserve the next cut's audio position", async () => {
  const kept = [[0, 0.1], [1, 1.10003125], [2, 2.1], [3, 3.1]];
  const out = await save(await video(), kept);
  const fourth = 4800 + 4802 + 4800;
  assert.equal(out.soundAt((fourth + 960) / RATE), 3 * RATE + 960);
});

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
  assert.equal(fake.open, 0, "every decoded frame was released");
});

test("a half-sample cut keeps the final source sample", async () => {
  const { soundAt } = await save(await video(), [[0, 9600.5 / RATE], [7.5, 8]]);
  assert.equal(soundAt(33600 / RATE), 8 * RATE - 1);
});

test("a half-sample join starts the next stretch on the same clock", async () => {
  const { soundAt } = await save(await video({ seconds: 2 }), [[0, 0.12], [0.57, 0.95390625], [1, 1.5]]);
  assert.equal(soundAt((24188 + 480) / RATE), RATE + 480);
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
  fake.onFrame = () => { if (++frames === 10) controller.abort(reason); };
  await assert.rejects(exportVideo(file, [[0, 8]], { signal: controller.signal }), error => error === reason);
  await settle();
  assert.ok(frames < 20, frames + " frames were encoded");
  assert.equal(fake.open, 0);
  await assert.rejects(exportVideo(file, [[0, 8]], { signal: controller.signal }), error => error === reason);
});

const captionSteps = ["last frame", "finalization", "readback", "validation", "completion"];
for (const [index, cancelAt] of captionSteps.entries()) {
  test(`caption export stops on cancellation (${cancelAt}) and can be retried`, async t => {
    const seconds = 5 / FPS, file = await video({ seconds, sound: false });
    const controller = new AbortController(), reason = new Error("Cancelled"), steps = [];
    const step = name => {
      steps.push(name);
      if (name === cancelAt) controller.abort(reason);
    };
    const finalize = Output.prototype.finalize;
    t.mock.method(Output.prototype, "finalize", function(...args) {
      const pending = finalize.apply(this, args);
      step("finalization");
      return pending;
    });
    // The storage stand-in reads the bytes from this map in getFile().
    const files = privateStorage(t);
    t.mock.method(files, "get", name => {
      step("readback");
      return Map.prototype.get.call(files, name);
    });
    // Only the track lookup after readback checks the saved file.
    let last, beforeRelease;
    const getTrack = Input.prototype.getPrimaryVideoTrack;
    t.mock.method(Input.prototype, "getPrimaryVideoTrack", function(...args) {
      if (steps.at(-1) === "readback") {
        step("validation");
        if (cancelAt === "validation" && !beforeRelease) {
          beforeRelease = settle().then(async () => [last, files.size, (await navigator.locks.query()).held.length]);
          return beforeRelease.then(() => null);
        }
      }
      return getTrack.apply(this, args);
    });
    globalThis.OffscreenCanvas = NumberedCanvas;
    t.after(() => { delete globalThis.OffscreenCanvas; });
    t.mock.method(VideoSample.prototype, "draw", drawNumber);
    const render = signal => exportVideo(file, [[0, seconds]], {
      signal,
      overlay({ canvas }) {
        if (canvas.number === 4) step("last frame");
        canvas.number += 100;
      },
      onProgress(fraction) {
        last = fraction;
        if (signal?.aborted) steps.push("progress after cancel");
        if (fraction === 1) step("completion");
      },
    });

    await assert.rejects(render(controller.signal), error => error === reason);
    if (cancelAt === "validation") assert.deepEqual(await beforeRelease, [0.99, 0, 0]);
    assert.deepEqual(steps, captionSteps.slice(0, index + 1));
    assert.equal(files.size, 0);
    assert.deepEqual((await navigator.locks.query()).held, []);
    await settle();
    assert.equal(fake.open, 0);

    steps.length = 0;
    const result = await render();
    assert.deepEqual(steps, captionSteps);
    const { frames } = await read(result.blob);
    assert.deepEqual(frames.map(frame => frame.id), [100, 101, 102, 103, 104]);
    await clearSaved(result.scratch);
  });
}

test("a broken picture or encoder fails the save and leaves nothing open", async () => {
  const file = await video(), damaged = { plain: true, code: "decode_failed", message: "Part of this video is damaged, so it can't be saved. Try another copy." };
  fake.breakAt = 60;
  await assert.rejects(exportVideo(file, [[0, 8]]), damaged);
  await assert.rejects(exportVideo(file, [[0, 1], [2.2, 8]]), damaged);
  // A stretch that is cut out does no harm.
  inStep(await save(file, [[0, 1], [4, 8]]), [[0, 1], [4, 8]]);
  // Short of memory, the same picture reads fine the second time.
  fake.breakOnce = true;
  await assert.rejects(exportVideo(file, [[0, 8]]), /broken picture/);
  resetFake();
  fake.onFrame = () => { throw new Error("encoder gone"); };
  await assert.rejects(exportVideo(file, [[0, 8]]), /encoder gone/);
  await settle();
  assert.equal(fake.open, 0);
});

test("files that cannot be edited say why", async () => {
  await assert.rejects(openVideo(new Blob(["not a video"])), { plain: true, code: "unsupported_format" });
  await assert.rejects(openVideo(await video({ sound: false })), { plain: true, message: /no sound/ });
  await assert.rejects(openVideo(await video({ picture: false })), { plain: true, message: /no picture/ });
  const file = await video({ seconds: 1 });
  // Known on opening, before anyone waits for the analysis.
  resetFake();
  fake.noPicture = true;
  await assert.rejects(openVideo(file), { plain: true, code: "unsupported_format" });
  resetFake();
  // About 6 Mbit/s, which the stand-in encoder refuses.
  await assert.rejects(openVideo(await video({ seconds: 1, pad: 30000 })), { plain: true, code: "not_supported" });
  await settle();
  assert.equal(fake.open, 0);
});

test("the stored copy is removed when it is no longer wanted, or was left behind", async t => {
  const files = privateStorage(t), file = await video({ seconds: 2 });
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
  fake.onFrame = () => controller.abort();
  await assert.rejects(exportVideo(file, [[0, 2]], { signal: controller.signal }), { name: "AbortError" });
  assert.equal(files.size, 0, "a cancelled export leaves nothing behind");
  resetFake();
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

  fake.breakAt = 30;
  await protectScenes(file, pieces);
  assert.deepEqual(pieces.map(piece => piece.manual), [undefined, undefined, true, true, false]);
  resetFake();
  fake.noPicture = true;
  await protectScenes(file, pieces);
  assert.ok(pieces.filter(piece => piece.pause).slice(1).every(piece => piece.manual));
  resetFake();
  delete globalThis.OffscreenCanvas;
  await protectScenes(file, pieces);
  assert.ok(pieces.at(-1).manual, "no way to look");
  await assert.rejects(protectScenes(file, pieces, AbortSignal.abort()), { name: "AbortError" });
  await settle();
  assert.equal(fake.open, 0);
});
