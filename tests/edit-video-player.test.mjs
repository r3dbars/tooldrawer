// The preview: two stand-in video elements on a clock the test moves by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { createPlayer } from "../src/tools/edit-video/player.js";
import { keptFromCuts } from "../src/tools/edit-video/cut-ranges.js";

const tick = () => new Promise(done => setImmediate(done));
class Video extends EventTarget {
  paused = true; muted = false; seeking = false; ended = false; readyState = 4; playbackRate = 1; seeks = 0; src = ""; at = 0; stuck = false;
  classes = new Set();
  classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  get currentTime() { return this.at; }
  set currentTime(t) { this.at = t; this.seeks++; }
  tracks = [];
  addTextTrack(kind) {
    const track = Object.assign(new EventTarget(), { kind, mode: "disabled", cues: new Set() });
    track.addCue = cue => track.cues.add(cue);
    track.removeCue = cue => track.cues.delete(cue);
    this.tracks.push(track);
    return track;
  }
  getAttribute(name) { return name === "src" ? this.src || null : null; }
  removeAttribute() { this.src = ""; }
  load() { this.at = 0; }
  async play() {
    if (this.refuse) throw Object.assign(new Error("refused"), { name: this.refuse });
    this.paused = false;
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    queueMicrotask(() => this.dispatchEvent(new Event("pause")));
  }
}
function setup(t, { kept = [[0, 1], [2, 3]], single = false, refresh = true, timers = true, cues = false } = {}) {
  const frames = new Map(), videos = [new Video(), new Video()], heard = [], states = [], errors = [];
  let id = 0, last;
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.requestAnimationFrame = fn => (refresh && frames.set(++id, fn), id);
  globalThis.cancelAnimationFrame = n => frames.delete(n);
  globalThis.document = { hidden: false };
  if (cues) globalThis.VTTCue = class { constructor(startTime, endTime) { Object.assign(this, { startTime, endTime }); } };
  t.after(() => { for (const name of ["requestAnimationFrame", "cancelAnimationFrame", "document", "VTTCue"]) delete globalThis[name]; });
  const player = createPlayer(videos, { single, onTime: time => { last = time; }, onState: on => states.push(on), onError: () => errors.push(1) });
  player.load("blob:video");
  player.cut(kept);
  return {
    player, videos, heard, states, errors,
    get last() { return last; },
    // Runs `seconds` of real time in 10 ms steps, noting what can be heard.
    async run(seconds) {
      for (let i = 0; i < Math.round(seconds * 100); i++) {
        for (const video of videos) {
          if (video.paused || video.stuck) continue;
          const was = video.at;
          video.at += 0.01 * video.playbackRate;
          // A browser reports cues on time, and the position only four times a second.
          for (const track of video.tracks) if ([...track.cues].some(({ startTime: at }) => track.mode === "hidden" && was < at && video.at >= at)) track.dispatchEvent(new Event("cuechange"));
          if (i % 25 === 24) video.dispatchEvent(new Event("timeupdate"));
        }
        for (const [key, fn] of [...frames]) {
          frames.delete(key);
          fn();
        }
        if (timers) t.mock.timers.tick(10);
        const loud = videos.filter(video => !video.paused && !video.muted);
        assert.ok(loud.length <= 1, "two copies are never heard at once");
        if (loud.length) heard.push(loud[0].at);
        await tick();
      }
    },
  };
}
const inside = (heard, kept) => heard.every(t => kept.some(([a, b]) => t >= a - 0.025 && t <= b + 0.025));

test("plays only what is kept, handing over at each cut without a stall", async t => {
  const kept = [[0.2, 1], [2, 3], [3.5, 4]], stage = setup(t, { kept });
  await stage.player.play();
  await stage.run(3);
  assert.ok(inside(stage.heard, kept));
  assert.ok(Math.abs(stage.heard.length / 100 - 2.3) < 0.08, stage.heard.length + " steps of sound");
  assert.equal(stage.player.playing, false);
  assert.equal(stage.states.at(-1), false);
  assert.ok(Math.abs(stage.last.total - 2.3) < 1e-9 && Math.abs(stage.last.edited - 2.3) < 1e-9);
  assert.equal(stage.videos.filter(video => video.classes.has("on")).length, 1);
});

// A chat panel that is covered or scrolled away gets no screen refreshes, though
// the page does not count as hidden and the sound goes on.
for (const single of [false, true]) test(`without screen refreshes ${single ? "one copy" : "the preview"} still skips every cut`, async t => {
  // The shape of the built-in sample: an um, a long pause, a short beat, another um.
  const kept = [[0, 0.6], [1.1, 1.7], [3.6, 3.717], [4.15, 4.8]], stage = setup(t, { kept, single, refresh: false });
  await stage.player.play();
  await stage.run(3);
  assert.ok(inside(stage.heard, kept), "heard " + stage.heard.filter(at => !inside([at], kept)));
  for (const [from, to] of kept) assert.ok(stage.heard.some(at => at > from && at < to), `played ${from} to ${to}`);
  assert.equal(stage.player.playing, false);
});

// A hidden page can have its timers slowed to one a second, while cues still come on time.
for (const single of [false, true]) for (const rate of [1, 2]) test(`without refreshes or timers, cues make every cut with ${single ? "one copy" : "two copies"} at ${rate}×`, async t => {
  const kept = [[0, 0.6], [1.1, 1.7], [3.6, 3.717], [4.15, 4.8]], stage = setup(t, { kept, single, refresh: false, timers: false, cues: true });
  stage.player.speed(rate);
  await stage.player.play();
  await stage.run(3);
  assert.ok(inside(stage.heard, kept), "heard " + stage.heard.filter(at => !inside([at], kept)));
  for (const [from] of kept) assert.ok(stage.heard.some(at => at >= from - 0.02 && at < from + 0.05 * rate), `heard the start of ${from}`);
  assert.equal(stage.player.playing, false);
  stage.player.dispose();
  assert.ok(stage.videos.every(video => video.tracks.every(track => !track.cues.size)), "no cues are left behind");
});

test("a cut noticed late still plays the next words from their start", async t => {
  // No refreshes, timers or cues: only the position, four times a second.
  const kept = [[0, 1.1], [2, 3], [4, 5]], stage = setup(t, { kept, refresh: false, timers: false });
  await stage.player.play();
  await stage.run(4);
  for (const [from] of kept) assert.ok(stage.heard.some(at => at >= from - 0.02 && at < from + 0.07), `heard the start of ${from}`);
  assert.equal(stage.player.playing, false);
});

test("with one copy, or once the second one breaks, it seeks across cuts instead", async t => {
  for (const single of [true, false]) {
    const stage = setup(t, { single });
    if (!single) stage.videos[1].dispatchEvent(new Event("error"));
    assert.equal(stage.errors.length, 0);
    await stage.player.play();
    await stage.run(2.2);
    assert.ok(inside(stage.heard, [[0, 1], [2, 3]]));
    assert.equal(stage.videos[1].paused, true);
    assert.equal(stage.player.playing, false);
  }
});

test("the preview clock stays stopped after pause or disposal without refreshes", async t => {
  const stage = setup(t, { refresh: false });
  await stage.player.play();
  await stage.run(0.2);
  stage.player.pause();
  const paused = stage.last;
  await stage.run(0.1);
  assert.equal(stage.last, paused);
  await stage.player.play();
  await stage.run(0.1);
  assert.ok(stage.last.source > paused.source);
  stage.player.dispose();
  const closed = stage.last;
  await stage.run(0.1);
  assert.equal(stage.last, closed);
});

test("a stalled second copy never leaves the deleted part playing", async t => {
  const stage = setup(t, { kept: [[0, 1], [6, 7]] });
  stage.videos[1].stuck = true;
  await stage.player.play();
  await stage.run(1.6);
  assert.ok(inside(stage.heard, [[0, 1], [6, 7]]));
  assert.ok(stage.player.time > 6, "arrived at the next kept part");
});

test("deleting under the playhead moves on, and deleting everything stops", async t => {
  const stage = setup(t, { kept: [[0, 10]] });
  await stage.player.play();
  await stage.run(0.5);
  stage.player.cut([[4, 10]]);
  await stage.run(0.05);
  assert.ok(stage.player.time >= 4);
  stage.player.cut([]);
  assert.equal(stage.player.playing, false);
  await stage.player.play();
  assert.equal(stage.player.playing, false);
});

test("pressing pause then play quickly keeps playing", async t => {
  const stage = setup(t, { kept: [[0, 10]] });
  await stage.player.play();
  stage.player.pause();
  await stage.player.play();
  await tick();
  assert.equal(stage.player.playing, true);
  stage.videos[0].pause(); // The lock screen.
  await tick();
  assert.equal(stage.player.playing, false);
});

test("a refused play is reported and an interrupted one is not", async t => {
  const stage = setup(t);
  stage.videos[0].refuse = "NotAllowedError";
  await assert.rejects(stage.player.play(), { name: "NotAllowedError" });
  assert.equal(stage.player.playing, false);
  stage.videos[0].refuse = "AbortError";
  await stage.player.play();
  assert.equal(stage.player.playing, false);
});

test("a video that cannot play says so once, and a new one starts fresh", async t => {
  const stage = setup(t);
  stage.videos[0].dispatchEvent(new Event("error"));
  stage.videos[0].dispatchEvent(new Event("error"));
  assert.equal(stage.errors.length, 1);
  await stage.player.play();
  assert.equal(stage.player.playing, false);
  stage.player.load("blob:another");
  await stage.player.play();
  assert.equal(stage.player.playing, true);
  stage.player.dispose();
  assert.equal(stage.player.playing, false);
  assert.ok(stage.videos.every(video => !video.src && video.paused));
});

test("playing again from the end starts over, and speed applies to both copies", async t => {
  const stage = setup(t, { kept: [[0.5, 1], [2, 2.5]] });
  stage.player.speed(2);
  stage.player.seekEdited(1);
  await stage.player.play();
  assert.equal(stage.player.time, 0.5);
  await stage.run(0.6);
  assert.ok(inside(stage.heard, [[0.5, 1], [2, 2.5]]));
  assert.equal(stage.player.playing, false);
  stage.player.seek(NaN);
  assert.equal(stage.player.time, 2.5);
});

test("edited seeks respect adjacent cuts and the last kept frame", t => {
  const stage = setup(t);
  let seed = 33;
  const frames = () => 1 + (seed = seed * 48271 % 2147483647) % 60;
  for (const fps of [24, 25, 30, 60]) {
    const join = frames() / fps, split = join + frames() / fps, resume = split + frames() / fps;
    const end = resume + 1 / fps;
    stage.player.cut(keptFromCuts([[join, split], [split, resume], [end, end + 1]], end + 1));
    stage.player.seekEdited(join - 0.0005);
    assert.equal(stage.player.time, join - 0.0005, "a seek before the join stays before the cut");
    stage.player.seekEdited(join);
    assert.equal(stage.player.time, resume, "the join starts the single remaining frame");
    stage.player.seekEdited(stage.last.total);
    assert.equal(stage.player.time, end, "the endpoint never advances into the deleted tail");
  }
});
