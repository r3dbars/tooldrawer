import assert from "node:assert/strict";
import test from "node:test";
import { watchJumps } from "../src/tools/find-moments/media.js";

test("a paused jump just before a cut ignores a packet from the next scene", async () => {
  const player = new EventTarget(), seeks = [];
  let time = 1.999;
  Object.assign(player, { paused: true, seeking: false });
  Object.defineProperty(player, "currentTime", {
    get: () => time,
    set(t) { seeks.push(t); time = t; },
  });
  const ctrl = new AbortController();
  try {
    // pictureSince can return the following packet in its 1 ms lookahead.
    const jumps = watchJumps(player, async () => 2, ctrl.signal);
    player.dispatchEvent(new Event("seeked"));
    await jumps.done();
    assert.deepEqual(seeks, []);
    assert.equal(jumps.time, 1.999);
    time = 2.75;
    player.dispatchEvent(new Event("seeked"));
    await jumps.done();
    assert.deepEqual(seeks, [2.001, 2.75]);
  } finally {
    ctrl.abort();
  }
});

test("a paused jump just before a cut gets its own picture, not the one from before the jump", async () => {
  const player = new EventTarget(), seeks = [];
  let time = 1.9995;
  Object.assign(player, { paused: true, seeking: false });
  Object.defineProperty(player, "currentTime", {
    get: () => time,
    set(t) { seeks.push(t); time = t; },
  });
  const ctrl = new AbortController();
  try {
    const jumps = watchJumps(player, async t => [0, 1, 2].findLast(from => from <= t + 0.001), ctrl.signal);
    for (const [at, went] of [[1.9995, [1.001, 1.9995]], [2, [2.001, 2.002]], [2.0005, [2.001, 2.002]], [1.5, [1.001, 1.5]]]) {
      seeks.length = 0;
      time = at;
      player.dispatchEvent(new Event("seeked"));
      await jumps.done();
      assert.deepEqual(seeks, went, "paused at " + at);
    }
  } finally {
    ctrl.abort();
  }
});
