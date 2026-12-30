import test from "node:test";
import assert from "node:assert/strict";

test("the video clock starts with the first track when the player counts the empty time before it", async () => {
  const { loadVideoMetadata, seekVideo } = await import("../src/tools/find-moments/scan.js");
  // Safari's player stays where it is put, also before the first picture.
  const player = duration => ({
    videoWidth: 640, videoHeight: 360, duration, currentTime: 0, readyState: 1,
    load() { this.onloadedmetadata(); },
    get currentTime() { return this.time ?? 0; },
    set currentTime(t) {
      this.time = t;
      this.readyState = 4;
      queueMicrotask(() => this.onseeked());
    },
  });
  const video = player(10.8), late = await loadVideoMetadata(video, "late", undefined, async () => ({ from: 1.5, to: 10.8 }));
  assert.equal(late.start, 1.5);
  assert.ok(Math.abs(late.duration - 9.3) < 1e-9);
  await seekVideo(video, 2);
  assert.equal(video.currentTime, 3.5);
  // Chrome's player moves to the start by itself, and for a WebM still counts the time before it.
  const moves = player(10.8);
  Object.defineProperty(moves, "currentTime", { get() { return this.time ?? 0; }, set(t) {
    this.time = Math.max(1.493, t);
    this.readyState = 4;
    queueMicrotask(() => this.onseeked());
  } });
  const webm = await loadVideoMetadata(moves, "webm", undefined, async () => ({ from: 1.493, to: 10.8 }));
  assert.equal(webm.start, 1.493);
  assert.ok(Math.abs(webm.duration - 9.307) < 1e-9);
  // A player that leaves the empty time out is at the file's own zero already.
  const cut = await loadVideoMetadata(player(9.3), "cut", undefined, async () => ({ from: 1.5, to: 10.8 }));
  assert.deepEqual([cut.start, cut.duration], [0, 9.3]);
  for (const span of [undefined, async () => null, async () => ({ from: 0, to: 0 })]) {
    const usual = await loadVideoMetadata(player(9.3), "usual", undefined, span);
    assert.deepEqual([usual.start, usual.duration], [0, 9.3]);
  }
});
