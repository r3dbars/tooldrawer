import test from "node:test";
import assert from "node:assert/strict";
import { Forecast } from "../src/tools/voice-stream.mjs";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
const article = (n, units = 50) => Array(n).fill(units);

// Replays the streaming decisions in voice.js on a virtual clock. Each
// sentence lasts units * perUnit seconds of audio and takes render(i, seconds)
// of wall time to synthesize (0 when cached). Playback starts after sentence
// i < n - 1 when canStart(buffered, rate, 0) passes. After a drain it resumes
// using the same recovery forecast as the player.
function simulate({ units, perUnit = 0.06, render, cached = [], rate = 1 }) {
  const plan = new Forecast(units);
  let clock = 0, cursor = 0, offset = 0, resumedAt = 0;
  let started = null, playing = false, stalled = false;
  const stalls = [];
  for (let i = 0; i < units.length; i++) {
    const seconds = units[i] * perUnit;
    const cost = cached[i] ? 0 : render(i, seconds);
    clock += cost;
    if (playing) {
      const runsOut = resumedAt + (cursor - offset) / rate;
      if (runsOut < clock) {
        offset = cursor;
        playing = false;
        stalled = true;
        stalls.push({ at: runsOut, waitingFor: i });
      }
    }
    cursor += seconds;
    plan.record(seconds, cost, !!cached[i]);
    if (started) {
      if (stalled && plan.canResume(cursor - offset, rate, stalls.length)) {
        stalled = false;
        playing = true;
        resumedAt = clock;
      }
    } else if (i < units.length - 1 && plan.canStart(cursor, rate, 0)) {
      started = { at: clock, after: i };
      playing = true;
      resumedAt = clock;
    }
  }
  return { started, stalls };
}

test("fast synthesis starts after the first sentence at every speed and never stalls", () => {
  for (const rate of SPEEDS) {
    const run = simulate({ units: article(40), render: (_, s) => s * 0.2, rate });
    assert.equal(run.started?.after, 0, `rate ${rate}`);
    assert.equal(run.stalls.length, 0, `rate ${rate}`);
  }
});

test("real-time synthesis starts within two sentences at 1x without stalls", () => {
  const run = simulate({ units: article(40), render: (_, s) => s, rate: 1 });
  assert.ok(run.started.after <= 1, JSON.stringify(run.started));
  assert.equal(run.stalls.length, 0);
});

test("a cold first render delays startup by a few sentences, not the whole article", () => {
  for (const rate of [1, 1.5]) {
    const run = simulate({ units: article(90), render: (i, s) => (i ? s * 0.3 : 12), rate });
    assert.ok(run.started && run.started.after <= 4, `rate ${rate}: ${JSON.stringify(run.started)}`);
    assert.equal(run.stalls.length, 0, `rate ${rate}`);
  }
});

test("slower playback never waits longer to start than faster playback", () => {
  for (const k of [0.3, 0.7, 1, 1.3, 2]) {
    let previous = -1;
    for (const rate of SPEEDS) {
      const run = simulate({ units: article(40), render: (_, s) => s * k, rate });
      const after = run.started?.after ?? Infinity;
      assert.ok(after >= previous, `k ${k} rate ${rate}: ${after} < ${previous}`);
      previous = after;
    }
  }
});

test("canStart is monotonic in buffered audio and playback speed", () => {
  const units = [40, 90, 30, 160, 60, 60, 20, 120, 80, 50];
  for (const perUnit of [0.04, 0.07]) for (const k of [0.4, 1, 1.6]) {
    const plan = new Forecast(units);
    plan.record(units[0] * perUnit, units[0] * perUnit * k, false);
    plan.record(units[1] * perUnit, units[1] * perUnit * k, false);
    for (const rate of SPEEDS) {
      let was = false;
      for (let available = 0; available <= 40; available += 0.25) {
        const now = plan.canStart(available, rate, 0);
        assert.ok(now || !was, `k ${k} rate ${rate}: lost readiness at ${available}s`);
        was = now;
      }
    }
    for (let available = 0.5; available <= 40; available += 0.5) {
      let was = true;
      for (const rate of SPEEDS) {
        const now = plan.canStart(available, rate, 0);
        assert.ok(was || !now, `k ${k} ${available}s: ready at ${rate}x but not slower`);
        was = now;
      }
    }
  }
});

test("constant throughput never stalls within three sentences of startup", () => {
  for (const k of [0.5, 0.9, 1, 1.1, 1.33, 2]) for (const rate of SPEEDS) {
    const run = simulate({ units: article(40), render: (_, s) => s * k, rate });
    if (!run.started || !run.stalls.length) continue;
    assert.ok(run.stalls[0].waitingFor > run.started.after + 3,
      `k ${k} rate ${rate}: ${JSON.stringify(run)}`);
  }
});

test("cached prefixes are not measurements and do not dilute the render cost", () => {
  const plan = new Forecast(article(10));
  plan.record(3, 0, true);
  plan.record(3, 0, true);
  // Plenty of cached audio, but nothing about this device's speed is known yet.
  assert.equal(plan.canStart(6, 1, 0), false);
  assert.equal(plan.measured, 0);
  assert.equal(plan.fraction, 0.2);
  // One slow render (2x real time). A cost averaged with the cached zeros
  // would look like real time and start with too little audio buffered.
  const slow = new Forecast(article(10));
  slow.record(3, 0, true);
  slow.record(3, 6, false);
  assert.equal(slow.canStart(6, 1, 0), false);
  assert.equal(slow.canStart(12, 1, 0), false);
  assert.equal(slow.canStart(18, 1, 0), true);
});

test("a cached prefix starts on the first fresh render without stalls at every speed", () => {
  const cached = Array(10).fill(true);
  for (const rate of SPEEDS) {
    const run = simulate({ units: article(30), render: (_, s) => s * 0.5, cached, rate });
    assert.equal(run.started?.after, 10, `rate ${rate}`);
    assert.equal(run.stalls.length, 0, `rate ${rate}`);
  }
});

test("a temporary slowdown recovers and then plays through without further stalls", () => {
  for (const rate of [1, 1.5]) {
    const run = simulate({
      units: article(40), rate,
      render: (i, s) => s * (i >= 8 && i < 20 ? 2.5 : 0.3),
    });
    assert.equal(run.started.after, 0);
    assert.ok(run.stalls.length >= 1, `rate ${rate}: throttle should drain`);
    assert.ok(run.stalls.every(s => s.waitingFor <= 22), `rate ${rate}: ${JSON.stringify(run.stalls)}`);
  }
});

test("a short opener needs half a second of playable audio", () => {
  const plan = new Forecast([4, 50, 50]);
  plan.record(0.3, 0.05, false);
  assert.equal(plan.canStart(0.3, 1, 0), false);
  assert.equal(new Forecast([50]).canStart(0, 1, 0), false);
  const finished = new Forecast([50]);
  finished.record(3, 9, false);
  assert.equal(finished.canStart(0, 2, 0), true);
});

test("sustained synthesis slower than playback stalls only a few times", () => {
  for (const [k, rate] of [[1.1, 1], [0.9, 1.5], [1.33, 2]]) {
    const run = simulate({ units: article(40), render: (_, s) => s * k, rate });
    assert.ok(run.stalls.length <= 3, `k ${k} rate ${rate}: ${run.stalls.length} stalls`);
  }
});

test("a steady 1.15x engine covers the deficit at 1.5x without waiting for the entire article", () => {
  const run = simulate({units:article(100), rate:1.5, render:(_,s)=>s/1.15});
  assert.ok(run.started && run.started.after < 30, JSON.stringify(run));
  assert.equal(run.stalls.length, 0);
});

test("sustained slowdown after a fast opening does not drain at every sentence", () => {
  for (const rate of [1, 1.5]) {
    const run = simulate({units:article(90), rate,
      render:(i,s)=>s*Math.min(1.5, .3 + Math.max(0,i-10)*.12)});
    assert.equal(run.started.after, 0);
    assert.ok(run.stalls.length <= 3, JSON.stringify(run.stalls));
  }
});
