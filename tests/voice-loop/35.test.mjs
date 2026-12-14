import test from "node:test";
import assert from "node:assert/strict";
import { SpeechQueue } from "../../src/tools/voice-stream.mjs";

// Synthetic 1 s phrases of 24 kHz mono PCM16 silence.
const part = start => ({ start, end: start + 1, bytes: new Uint8Array(48000) });
const near = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${label}: ${actual} is not ${expected}`);

// A stand-in clock that records every scheduled source.
function context() {
  const ctx = {
    state: "running", currentTime: 0, destination: {}, nodes: [],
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

test("ended callbacks from before a pause cannot move the restarted clock or signal the end", () => {
  const ctx = context();
  let drains = 0;
  const q = new SpeechQueue(() => { drains++; });
  q.ctx = ctx;

  // First run: two phrases at normal speed, paused halfway into the first.
  q.start([part(0), part(1)], 1);
  const old = ctx.nodes.slice();
  assert.equal(old.length, 2);
  const stale = old.map(node => node.onended);
  assert.ok(stale.every(fn => typeof fn === "function"));
  ctx.currentTime = 0.545;
  q.pause();
  near(q.offset, 0.5, "paused offset");
  assert.equal(q.playing, false);
  assert.ok(old.every(node => node.stopped && node.onended === null), "pause stops and detaches old sources");

  // An old callback that was already in flight lands while paused.
  stale.forEach(fn => fn());
  assert.equal(drains, 0, "no end signal while paused");
  near(q.time, 0.5, "paused clock");

  // Restart later at double speed from the paused position.
  ctx.currentTime = 2;
  q.start([part(0), part(1), part(2)], 2);
  const fresh = ctx.nodes.slice(old.length);
  assert.equal(fresh.length, 3);
  near(fresh[0].when, 2.045, "first new phrase start");
  near(fresh[0].offset, 0.25, "first new phrase skip");
  near(fresh[2].when, 2.795, "last new phrase start");
  ctx.currentTime = 2.545;
  near(q.time, 1.5, "restarted clock");

  // Two new phrases end normally, leaving only the last one playing.
  fresh[0].onended();
  fresh[1].onended();
  assert.equal(q.sources.size, 1);
  assert.equal(drains, 0);

  // Stale callbacks now arrive while exactly one new source remains.
  ctx.currentTime = 3;
  stale.forEach(fn => fn());
  assert.equal(drains, 0, "stale callbacks must not signal the end");
  assert.equal(q.playing, true, "stale callbacks must not stop playback");
  assert.equal(q.sources.size, 1, "stale callbacks must not remove new sources");
  assert.equal(q.end, 3);
  near(q.offset, 0.5, "offset unchanged by stale callbacks");
  near(q.time, 2.41, "clock unchanged by stale callbacks");
  assert.equal(fresh[2].disconnects, 0);
  assert.equal(fresh[2].stopped, false);

  // The real last source ends: exactly one end signal at the true end.
  fresh[2].onended();
  assert.equal(drains, 1);
  assert.equal(q.playing, false);
  near(q.offset, 3, "drained offset");

  // Stale callbacks after the end still do nothing.
  stale.forEach(fn => fn());
  assert.equal(drains, 1, "no second end signal");
  near(q.time, 3, "final clock");
});
