import test from "node:test";
import assert from "node:assert/strict";
import { SpeechQueue } from "../src/tools/voice-stream.mjs";

// Whole-second 24 kHz mono PCM16 phrases. Each one schedules a 1 s buffer at rate 1.
const part = start => ({ start, end: start + 1, bytes: new Uint8Array(48000) });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

async function settled(promise) {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  await new Promise(setImmediate);
  return done;
}

function context({ state = "running", resume } = {}) {
  const ctx = {
    state, currentTime: 0, destination: {}, nodes: [], resumes: 0,
    resume() { ctx.resumes++; return resume(ctx); },
    createBuffer: (channels, length, sampleRate) => ({ length, duration: length / sampleRate, copyToChannel() {} }),
    createBufferSource() {
      const node = {
        onended: null, stopped: false, disconnects: 0,
        connect(to) { assert.equal(to, ctx.destination); },
        disconnect() { node.disconnects++; },
        start(when, offset) { node.when = when; node.offset = offset; },
        stop() { node.stopped = true; },
      };
      ctx.nodes.push(node);
      return node;
    },
  };
  return ctx;
}

// unlock() builds its own AudioContext, so stand one in for the test's duration.
function install(t, make) {
  const made = [], before = globalThis.AudioContext;
  globalThis.AudioContext = function (options) {
    const ctx = make();
    ctx.options = options;
    made.push(ctx);
    return ctx;
  };
  t.after(() => {
    if (before === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = before;
  });
  return made;
}

test("a delayed resume holds unlock until the clock runs, and playback starts from the resumed time", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let wake;
  const made = install(t, () => context({ state: "suspended", resume: ctx => new Promise(resolve => {
    wake = () => { ctx.state = "running"; ctx.currentTime = .3; resolve(); };
  }) }));
  const q = new SpeechQueue(() => {});
  const unlocking = q.unlock();
  t.mock.timers.tick(400);
  assert.equal(await settled(unlocking), false);
  wake();
  assert.equal(await settled(unlocking), true);
  assert.equal(await unlocking, undefined);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].options, { sampleRate: 24000 });
  assert.equal(q.ctx.state, "running");

  // A later gesture reuses the running clock instead of building or resuming another.
  assert.equal(q.unlock(), undefined);
  assert.equal(made.length, 1);
  assert.equal(q.ctx.resumes, 1);

  q.offset = 0;
  q.start([part(0), part(1)], 1);
  const [a, b] = q.ctx.nodes;
  near(a.when, .345);
  near(b.when, 1.345);
  assert.equal(q.time, 0);
  q.ctx.currentTime = 1.345;
  near(q.time, 1);
});

test("a rejected resume or constructor leaves unlock resolved and the clock visibly not running", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let allow = false;
  install(t, () => context({ state: "suspended", resume: ctx => allow
    ? Promise.resolve().then(() => { ctx.state = "running"; })
    : Promise.reject(Object.assign(new Error("gesture required"), { name: "NotAllowedError" })) }));
  const q = new SpeechQueue(() => assert.fail("nothing was played"));
  assert.equal(await q.unlock(), undefined);
  assert.equal(q.ctx.state, "suspended");
  assert.equal(q.playing, false);
  assert.equal(q.ctx.nodes.length, 0);

  // The next gesture retries on the same context.
  const ctx = q.ctx;
  allow = true;
  await q.unlock();
  assert.equal(q.ctx, ctx);
  assert.equal(ctx.resumes, 2);
  assert.equal(ctx.state, "running");

  install(t, () => { throw new Error("AudioContext unavailable"); });
  const bare = new SpeechQueue(() => {});
  assert.equal(bare.unlock(), undefined);
  assert.equal(bare.ctx, undefined);
});

test("a hung resume gives up after one second, retries on the next gesture, and a late resume is not repeated", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let late;
  install(t, () => context({ state: "suspended", resume: ctx => new Promise(resolve => {
    late = () => { ctx.state = "running"; resolve(); };
  }) }));
  const q = new SpeechQueue(() => {});
  const unlocking = q.unlock();
  t.mock.timers.tick(999);
  assert.equal(await settled(unlocking), false);
  t.mock.timers.tick(1);
  assert.equal(await settled(unlocking), true);
  assert.equal(q.ctx.state, "suspended");
  assert.equal(q.playing, false);

  const again = q.unlock();
  assert.equal(q.ctx.resumes, 2);
  t.mock.timers.tick(999);
  assert.equal(await settled(again), false);
  t.mock.timers.tick(1);
  assert.equal(await settled(again), true);

  late();
  await new Promise(setImmediate);
  assert.equal(q.ctx.state, "running");
  assert.equal(q.unlock(), undefined);
  assert.equal(q.ctx.resumes, 2);
});

test("pause cancels every source, and their ended callbacks cannot drain or move the restarted clock", () => {
  let drains = 0;
  const q = new SpeechQueue(() => drains++);
  q.ctx = context();
  q.offset = 0;
  const parts = [part(0), part(1), part(2)];
  q.start(parts, 1);
  const first = q.ctx.nodes.slice();
  const stale = first.map(node => node.onended);
  assert.equal(q.sources.size, 3);

  q.ctx.currentTime = 1.545;
  q.pause();
  near(q.offset, 1.5);
  assert.equal(q.playing, false);
  assert.equal(q.sources.size, 0);
  for (const node of first) {
    assert.equal(node.onended, null);
    assert.equal(node.stopped, true);
    assert.equal(node.disconnects, 1);
  }
  // Handlers captured before the cancel still find nothing to drain.
  for (const fire of stale) fire();
  assert.equal(drains, 0);
  near(q.offset, 1.5);
  assert.equal(q.playing, false);

  q.start(parts, 1);
  const second = q.ctx.nodes.slice(first.length);
  assert.equal(second.length, 2);
  near(second[0].offset, .5);
  near(second[0].when, 1.59);
  near(second[1].when, 2.09);
  assert.equal(second[1].offset, 0);

  // Ended events for the stopped sources arrive after playback restarted.
  for (const fire of stale) fire();
  assert.equal(drains, 0);
  assert.equal(q.playing, true);
  assert.equal(q.sources.size, 2);
  q.ctx.currentTime = 2.09;
  near(q.time, 2);

  second[0].onended();
  assert.equal(drains, 0);
  second[1].onended();
  second[1].onended();
  assert.equal(drains, 1);
  assert.equal(q.offset, 3);
  assert.equal(q.playing, false);
  assert.equal(q.time, 3);
});

test("a delayed ended callback neither overruns the clock nor drains speech appended before it arrives", () => {
  let drains = 0;
  const q = new SpeechQueue(() => drains++);
  q.ctx = context();
  q.offset = 0;
  q.start([part(0)], 1);
  const [first] = q.ctx.nodes;

  // The phrase finished at 1.045 but its ended event has not been delivered.
  q.ctx.currentTime = 1.4;
  near(q.time, 1);
  q.append(part(1));
  const next = q.ctx.nodes[1];
  near(next.when, 1.4);
  assert.equal(next.offset, 0);
  near(q.time, 1);

  first.onended();
  assert.equal(drains, 0);
  assert.equal(q.playing, true);
  assert.equal(q.sources.size, 1);
  q.ctx.currentTime = 2.4;
  near(q.time, 2);

  next.onended();
  assert.equal(drains, 1);
  assert.equal(q.offset, 2);
  assert.equal(q.playing, false);
  assert.equal(q.time, 2);
});

test("a long script keeps a bounded stretch of speech on the clock, in order and without a gap", () => {
  let drains = 0;
  const q = new SpeechQueue(() => drains++);
  q.ctx = context();
  const parts = Array.from({ length: 700 }, (_, i) => part(i));
  // Half the script is ready at the start and the rest arrives while it plays.
  q.start(parts.slice(0, 350), 1);
  for (const later of parts.slice(350)) q.append(later);
  assert.equal(q.sources.size, 30);

  let most = 0;
  for (let i = 0; i < 700; i++) {
    const node = q.ctx.nodes[i];
    near(node.when, .045 + i);
    assert.equal(node.offset, 0);
    // The ended event arrives a little late, as it does on a busy page.
    q.ctx.currentTime = node.when + 1.2;
    node.onended();
    most = Math.max(most, q.sources.size);
  }
  assert.ok(most <= 31, `${most} sources at once`);
  assert.equal(q.ctx.nodes.length, 700);
  assert.equal(drains, 1);
  assert.equal(q.time, 700);
  assert.deepEqual(q.gaps, { gaps: 0, gap_ms: 0, gap_max_ms: 0 });
});

test("two phrases always follow the one playing, however long they are", () => {
  const q = new SpeechQueue(() => {});
  q.ctx = context();
  const long = start => ({ start, end: start + 40, bytes: new Uint8Array(40 * 48000) });
  q.start([long(0), long(40), long(80), long(120)], 1);
  assert.equal(q.sources.size, 3);
  q.ctx.currentTime = 40.1;
  q.ctx.nodes[0].onended();
  assert.equal(q.sources.size, 3);
  near(q.ctx.nodes[3].when, 120.045);
});

test("a pause drops speech still waiting, and a restart picks it up from the same place", () => {
  const q = new SpeechQueue(() => {});
  q.ctx = context();
  const parts = Array.from({ length: 100 }, (_, i) => part(i));
  q.start(parts, 1);
  q.ctx.currentTime = 10.545;
  q.pause();
  near(q.offset, 10.5);
  assert.equal(q.waiting.length, 0);
  // Speech that arrives while paused is scheduled by the restart, not before it.
  parts.push(part(100));
  q.append(parts.at(-1));
  assert.equal(q.sources.size, 0);
  const before = q.ctx.nodes.length;
  q.start(parts, 1);
  near(q.ctx.nodes[before].offset, .5);
  assert.equal(q.ctx.nodes.length - before + q.waiting.length, 91);
});
