// Slides and other pictures that stay on screen for long. The browser tests make a real one.
import assert from "node:assert/strict";
import test from "node:test";
import { scanFrames } from "../src/tools/find-moments/scan.js";

test("a picture Chrome skips is read from the file, and the player gets a time where it can show it", async t => {
  const before = { document: globalThis.document, VideoFrame: globalThis.VideoFrame };
  t.after(() => { for (const [name, was] of Object.entries(before)) if (was) globalThis[name] = was; else delete globalThis[name]; });
  // Slides at 0, 3.3 and 6.3 s. The player leaves each one early, and cannot stay on the third at all.
  const slides = [0, 3.3, 6.3], skips = [0.2, 3.5, 6.3, 20], drawn = [], read = [], closed = [];
  const shown = time => [0, 3.3, 6.3, 9][skips.findIndex(end => time < end)];
  const context = {
    drawImage(from) { drawn.push(shown(from.currentTime)); },
    getImageData: () => ({ data: new Uint8ClampedArray(224 * 224 * 4) }),
  };
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  globalThis.VideoFrame = class {
    constructor(video) { this.timestamp = shown(video.currentTime) * 1e6; }
    close() { closed.push(this); }
  };
  const video = {
    paused: true,
    duration: 9.3,
    get currentTime() { return this.time ?? 0; },
    set currentTime(time) { this.time = time; queueMicrotask(() => this.onseeked()); },
  };
  const scan = extra => scanFrames(null, video, [0.1, 1, 2, 3.4, 5, 7, 8, 9.1], 1, {
    encode: (_, count) => ({ dim: 1, embeddings: new Float32Array(count) }), ...extra,
  });
  const thumbs = [];
  const frames = await scan({
    thumbnail: draw => { draw(context, 224, 224); thumbs.push(drawn.pop()); },
    async pictureAt(time) { read.push(time); const slide = slides.findLast(s => s <= time); return { sample: { draw(g, ...rect) { assert.equal(g, context); assert.deepEqual(rect, [0, 0, 224, 224]); drawn.push(slide); }, close() { closed.push(slide); } }, from: slide }; },
  });
  assert.deepEqual(drawn, [0, 0, 0, 3.3, 3.3, 6.3, 6.3, 9]);
  assert.deepEqual(read, [1, 2, 5, 7, 8]);
  assert.deepEqual(thumbs, drawn);
  assert.deepEqual(closed.filter(Number.isFinite), [0, 0, 3.3, 6.3, 6.3]);
  assert.deepEqual(frames.map(f => f.at && Number(f.at.toFixed(6))), [undefined, 0.001, 0.001, undefined, 3.301, 6.299, 6.299, undefined]);
  assert.ok(closed.length >= 8);

  // A file that cannot be read again leaves what the player shows.
  drawn.length = 0;
  const plain = await scan({ pictureAt: async () => null });
  assert.deepEqual(drawn, [0, 3.3, 3.3, 3.3, 6.3, 9, 9, 9]);
  assert.ok(plain.every(f => !("at" in f)));
});

test("a player that cannot say what it shows is not trusted while a picture stays up", async t => {
  const before = { document: globalThis.document, VideoFrame: globalThis.VideoFrame };
  t.after(() => { for (const [name, was] of Object.entries(before)) if (was) globalThis[name] = was; else delete globalThis[name]; });
  const drawn = [], context = { drawImage: () => drawn.push("player"), getImageData: () => ({ data: new Uint8ClampedArray(224 * 224 * 4) }) };
  globalThis.document = { createElement: () => ({ getContext: () => context }) };
  // Safari's engine gives a picture the time the player is at.
  globalThis.VideoFrame = class { constructor(video) { this.timestamp = Math.round(video.currentTime * 1e6); } close() {} };
  const video = { paused: true, duration: 9 };
  Object.defineProperty(video, "currentTime", { get() { return this.time ?? 0; }, set(time) { this.time = time; queueMicrotask(() => this.onseeked()); } });
  const options = {
    encode: (_, count) => ({ dim: 1, embeddings: new Float32Array(count) }),
    pictureAt: async time => { read.push(time); return { from: since(time), sample: { draw: () => drawn.push(since(time)), close() { closed.push(since(time)); } } }; },
  };
  // New pictures up to 4 s, then one each at 4 and 6.9 s.
  const since = time => time >= 6.9 ? 6.9 : time >= 4 ? 4 : Math.floor(time * 30) / 30, read = [], closed = [];
  const frames = await scanFrames(null, video, [1.51, 4.1, 4.5, 5.5, 6.5, 7.5, 8.5], 1, { ...options, pictureSince: async time => since(time) });
  assert.deepEqual(drawn, ["player", "player", 4, 4, 4, 6.9, 6.9]);
  assert.deepEqual([read, closed], [[4.5, 7.5], [4, 6.9]], "each held picture is read once, and let go");
  assert.ok(frames.every(f => !("at" in f)), "the page itself brings the player to the right picture");
  drawn.length = 0;
  await scanFrames(null, video, [1.5, 5.5], 1, options);
  assert.deepEqual(drawn, ["player", "player"]);
  // One that cannot be read leaves what the player shows.
  await scanFrames(null, video, [5.5, 6.5], 1, { ...options, pictureAt: async () => null, pictureSince: async time => since(time) });
  assert.deepEqual(drawn, Array(4).fill("player"));
});

/** A player that takes a moment to jump. `went` lists where it was sent. */
function jumper() {
  const player = new EventTarget(), went = [];
  let at = 0;
  Object.assign(player, { paused: true, seeking: false, went });
  Object.defineProperty(player, "currentTime", { configurable: true, get: () => at, set(time) {
    went.push(Number(time.toFixed(3)));
    at = time;
    player.seeking = true;
    setTimeout(() => { if (at === time) { player.seeking = false; player.dispatchEvent(new Event("seeked")); } }, 2);
  } });
  return player;
}

test("a jump into a held picture goes by where that picture starts, and says the wanted time throughout", async t => {
  const was = globalThis.VideoFrame;
  t.after(() => { if (was) globalThis.VideoFrame = was; else delete globalThis.VideoFrame; });
  let offset = 0;
  globalThis.VideoFrame = class { constructor(video) { this.timestamp = (video.currentTime - offset) * 1e6; } close() {} };
  const { watchJumps } = await import("../src/tools/find-moments/media.js");
  let slow;
  const since = async time => (await slow, time >= 20 ? 20 : time >= 10 ? 10 : null);
  const player = jumper(), stop = new AbortController(), jumps = watchJumps(player, since, stop.signal), times = new Set();
  const timer = setInterval(() => times.add(jumps.time), 0);
  player.currentTime = 25;
  await jumps.done();
  clearInterval(timer);
  assert.deepEqual(player.went, [25, 20.001, 25]);
  assert.deepEqual([...times], [25]);
  // Ordinary pictures are left alone.
  player.currentTime = 5;
  await jumps.done();
  assert.deepEqual(player.went.splice(0), [25, 20.001, 25, 5]);
  // Someone moves the line while the player is on its way. That place wins, and is made right too.
  player.addEventListener("seeked", () => setTimeout(() => { player.currentTime = 12; }, 1), { once: true });
  player.currentTime = 25;
  await new Promise(done => setTimeout(done, 40));
  await jumps.done();
  assert.equal(player.currentTime, 12);
  assert.deepEqual(player.went.slice(-2), [10.001, 12]);
  // A quick second jump that lands while the first is still being looked up is made right too.
  player.went.length = 0;
  slow = new Promise(done => setTimeout(done, 20));
  player.addEventListener("seeked", () => { player.currentTime = 25; }, { once: true });
  player.currentTime = 5;
  await new Promise(done => setTimeout(done, 40));
  await jumps.done();
  assert.deepEqual(player.went, [5, 25, 20.001, 25]);
  // Chrome says which picture it shows, and is not sent anywhere.
  offset = 1;
  player.went.length = 0;
  player.currentTime = 25;
  await jumps.done();
  assert.deepEqual(player.went, [25]);
  offset = 0;
  player.currentTime = 20;
  await jumps.done();
  assert.deepEqual(player.went, [25, 20], "nor when it is right at the start of a picture");
  stop.abort();
});

test("a picture the player shows too early is covered by the right one until it is due", async t => {
  const names = ["VideoFrame", "document", "requestAnimationFrame"], was = names.map(name => globalThis[name]);
  t.after(() => names.forEach((name, i) => { if (was[i]) globalThis[name] = was[i]; else delete globalThis[name]; }));
  // Pictures at 0, 10 and 20 s. From 12 s on the player already shows the one from 20 s.
  const own = time => time >= 12 ? 20 : time >= 10 ? 10 : 0, right = time => time >= 20 ? 20 : time >= 10 ? 10 : 0;
  globalThis.VideoFrame = class { constructor(video) { this.timestamp = own(video.currentTime) * 1e6; } close() {} };
  globalThis.document = { createElement: () => ({ getContext() { return this; }, remove() { onPage.delete(this); } }) };
  let tick;
  globalThis.requestAnimationFrame = go => { tick = go; };
  const { watchJumps } = await import("../src/tools/find-moments/media.js");
  const onPage = new Set(), player = Object.assign(jumper(), { videoWidth: 640, videoHeight: 360, after: canvas => onPage.add(canvas) });
  let open = 0;
  const jumps = watchJumps(player, async () => assert.fail("Chrome is not asked to jump twice"), undefined, async time => {
    open++;
    return { from: right(time), sample: { draw: (canvas, ...rect) => { canvas.shows = right(time); assert.deepEqual(rect, [0, 0, 640, 360]); }, close: () => open-- } };
  });
  const go = async time => { player.currentTime = time; await jumps.done(); };
  await go(5);
  assert.equal(jumps.cover ?? null, null);
  await go(15);
  assert.equal(jumps.cover.shows, 10);
  assert.deepEqual([...onPage], [jumps.cover]);
  assert.deepEqual(player.went, [5, 15], "the player stays where it was put");
  await go(18);
  assert.deepEqual([[...onPage].length, jumps.cover.shows], [1, 10]);
  await go(5);
  assert.deepEqual([onPage.size, jumps.cover], [0, null]);
  // It stays while the player plays on, up to the player's own picture.
  await go(18);
  player.paused = false;
  player.dispatchEvent(new Event("play"));
  Object.defineProperty(player, "currentTime", { configurable: true, get: () => 19.9, set() {} });
  tick();
  assert.equal(onPage.size, 1);
  Object.defineProperty(player, "currentTime", { configurable: true, get: () => 20.01, set() {} });
  tick();
  assert.equal(onPage.size, 0);
  assert.equal(open, 0, "every picture is let go");
});

test("a late answer never covers a place the person has left", async t => {
  const was = globalThis.VideoFrame;
  t.after(() => { if (was) globalThis.VideoFrame = was; else delete globalThis.VideoFrame; });
  globalThis.VideoFrame = class { constructor(video) { this.timestamp = (video.currentTime >= 12 ? 20 : 0) * 1e6; } close() {} };
  const { watchJumps } = await import("../src/tools/find-moments/media.js");
  const player = jumper();
  let closed = 0;
  // Meanwhile the line goes to 5 s and gets there.
  const jumps = watchJumps(player, async () => null, undefined, async () => {
    player.currentTime = 5;
    await new Promise(done => setTimeout(done, 20));
    return { from: 10, sample: { draw: () => assert.fail("drawn"), close: () => closed++ } };
  });
  player.currentTime = 15;
  await new Promise(done => setTimeout(done, 40));
  await jumps.done();
  assert.deepEqual([jumps.cover ?? null, closed, player.currentTime], [null, 1, 5]);
  // A file that cannot be read leaves what the player shows.
  const plain = jumper(), left = watchJumps(plain, async () => null, undefined, async () => null);
  plain.currentTime = 15;
  await left.done();
  assert.equal(left.cover ?? null, null);
});
