// Saving in Reframe Video, on the numbered videos of numbered-video.mjs. What each
// layout draws is covered in reframe-video-compositor.test.mjs. Here the canvas only
// remembers which picture it was given.
import test from "node:test";
import assert from "node:assert/strict";
import { VideoSample } from "mediabunny";
import { exportReframed } from "../src/tools/reframe-video/media.js";
import { FPS, NumberedCanvas, RATE, drawNumber, fake, privateStorage, read, resetFake, settle, video } from "./numbered-video.mjs";

globalThis.OffscreenCanvas = NumberedCanvas;
VideoSample.prototype.draw = drawNumber;
test.beforeEach(resetFake);

const width = 1280, height = 720;
const framing = { layout: "single", width, height, outW: 1080, outH: 1920, views: [{ kind: "crop", src: { x: 400, y: 0, w: 405, h: 720 }, dst: { x: 0, y: 0, w: 1080, h: 1920 } }] };
const wide = options => video({ seconds: 4, width, height, ...options });
const save = async (file, options) => {
  const asked = [], result = await exportReframed(file, at => { asked.push(at); return framing; }, options), out = { ...result, ...await read(result.blob) };
  out.frames.forEach((frame, i) => assert.ok(Math.abs(asked[i] - frame.at) < 1e-3, `the camera at ${frame.at} is the one for ${asked[i]}`));
  return out;
};
// The original's own sound plays at every moment.
const soundInStep = ({ soundAt }) => { for (const t of [0.5, 1, 2, 3.5]) assert.ok(Math.abs(soundAt(t) - t * RATE) < 3, `sound at ${t} is from ${soundAt(t) / RATE}`); };
const released = async () => {
  await settle();
  assert.equal(fake.open, 0, "every decoded frame was released");
};

test("every frame keeps its time in the vertical file, and the sound is copied", async () => {
  const seen = [], out = await save(await wide(), { onProgress: f => seen.push(f) });
  assert.deepEqual([out.mp4, out.audioCopied, out.size], [true, true, [720, 1280]]);
  assert.deepEqual(out.frames.map(frame => frame.id), Array.from({ length: 4 * FPS }, (_, i) => i));
  out.frames.forEach((frame, i) => assert.ok(Math.abs(frame.at - i / FPS) < 1e-3, `frame ${i} at ${frame.at}`));
  soundInStep(out);
  assert.deepEqual(seen, seen.slice().sort((a, b) => a - b));
  assert.equal(seen.at(-1), 1);
  await released();
});

test("a held picture is drawn 24 times a second while the camera moves", async () => {
  const file = await wide({ fps: 2 });
  assert.equal((await save(file)).frames.length, 8, "a still camera adds nothing");
  const moving = await save(file, { movesFn: () => true });
  assert.equal(moving.frames.length, 4 * 24);
  assert.ok(Math.abs(moving.lengths[0] - 4) < 0.05);
});

test("sound that MP4 cannot hold is encoded again and stays in step across a gap", async () => {
  const out = await save(await wide({ sound: "opus", skip: n => n > 60 ? 4096 : 0 }));
  assert.equal(out.audioCopied, false);
  soundInStep(out);
  await released();
});

test("a silent video saves without sound", async () => {
  const out = await save(await wide({ sound: null }));
  assert.deepEqual([out.lengths.length, out.frames.length], [1, 4 * FPS]);
});

test("cancelling rejects with the reason, and a broken picture fails in plain words", async () => {
  const file = await wide(), controller = new AbortController(), reason = new Error("Changed my mind");
  let frames = 0;
  fake.onFrame = () => { if (++frames === 10) controller.abort(reason); };
  await assert.rejects(save(file, { signal: controller.signal }), error => error === reason);
  assert.ok(frames < 20, frames + " frames were encoded");
  await released();
  resetFake();
  fake.breakAt = 60;
  await assert.rejects(save(file), { plain: true });
  await released();
});

test("without storage, a video too long for memory is refused before it is read", async () => {
  const file = await wide({ frames: 2, frameTime: i => i * 850, sound: null });
  await assert.rejects(save(file), { plain: true, code: "too_large", message: /no room to save/ });
  await released();
});

test("the file waits in private storage, and nothing is left behind by a crash, a cancel or a full disk", async t => {
  const files = privateStorage(t), file = await wide({ seconds: 12 });
  files.set("from-a-crashed-tab", new Uint8Array(9));
  const { scratch } = await save(file);
  assert.deepEqual([...files.keys()], [scratch]);
  const controller = new AbortController();
  fake.onFrame = () => controller.abort();
  await assert.rejects(save(file, { signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual([...files.keys()], [scratch]);
  resetFake();
  files.full = true;
  await assert.rejects(save(file), { plain: true, code: "quota_exceeded" });
  assert.deepEqual([...files.keys()], [scratch]);
});

test("a fast video keeps every frame up to 60 a second, and every other one above", async () => {
  for (const [fps, step] of [[50, 1], [90, 2]]) {
    const { frames } = await save(await wide({ fps, frames: 4 * fps }));
    assert.deepEqual(frames.map(frame => frame.id), Array.from({ length: 4 * fps / step }, (_, i) => i * step));
    for (const { id, at } of frames) assert.ok(Math.abs(at - id / fps) < 1e-3, `frame ${id} at ${at}`);
  }
});
