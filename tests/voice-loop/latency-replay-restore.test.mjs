import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceLatency } from "../../scripts/analytics/voice-latency.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const ORIGINAL_MS = 1834;  // first play of a freshly generated take
const RESTORED_MS = 17;    // replay of the cached take after a restore, timed from the cache-hit run

// One normalized event. Events that share `second` model one Worker batch.
function ev(visit, run, event, action, second, extra = {}) {
  return {
    event, uuid: randomUUID(), distinct_id: visit, timestamp: new Date(T0 + 1000 * second).toISOString(),
    properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action, run, ...extra },
  };
}

// The original take: started, ready, then its own playback actions.
function original(visit, run, playback) {
  return [
    ev(visit, run, "td_run_started", "script", 0, { warm: false }),
    ev(visit, run, "td_run_finished", "ready", 1, { warm: false, ms: 4200, backend: "webgpu", reused: 0, chunks: 3 }),
    ...playback,
  ];
}

// A cache hit later in the visit: a new run ends cached, the original run is restored, and the
// replay reports on the original run. Everything in `group` arrives in one batch.
function cacheHit(visit, originalRun, second, replay = ["started", { ms: RESTORED_MS, player: "web_audio" }]) {
  const hit = randomUUID();
  return [
    ev(visit, hit, "td_run_started", "script", second, { warm: true }),
    ev(visit, hit, "td_run_finished", "ready", second, { warm: true, ms: 3, cache: true, model: "cached" }),
    ev(visit, originalRun, "td_artifact", "restored", second),
    ev(visit, originalRun, "td_playback", replay[0], second, replay[1]),
  ];
}

const orders = events => [events, [...events].reverse(), [...events.slice(3), ...events.slice(0, 3)]];
const rowFor = (r, reuse) => r.rows.find(row => row.reuse === reuse);

test("a replay batched with its restore keeps the original first-play timing", () => {
  const visit = randomUUID(), run = randomUUID();
  const data = [
    ...original(visit, run, [ev(visit, run, "td_playback", "started", 2, { ms: ORIGINAL_MS, player: "media" })]),
    ...cacheHit(visit, run, 9),
  ];
  for (const events of orders(data)) {
    const r = voiceLatency(events);
    const first = rowFor(r, "none");
    assert.deepEqual([first.start.n, first.start.p50, first.start.max], [1, ORIGINAL_MS, ORIGINAL_MS]);
    assert.equal(first.raw_starts, 1, "the restored replay is not a second start of the original take");
    assert.equal(first.repeated_playback_starts, 0);
    assert.deepEqual([first.start.players.media, first.start.players.web_audio], [1, 0]);

    const cached = rowFor(r, "cached");
    assert.equal(cached.runs, 1);
    assert.equal(cached.start.n, 0, "the replay belongs to neither run's first-play timing");
    assert.ok(!JSON.stringify(r.rows).includes(`:${RESTORED_MS},`), "restored startup ms leaks into a distribution");
  }
});

test("an original start that ties its own restore is never timed as either play", () => {
  const visit = randomUUID(), run = randomUUID();
  // Play, then a quick text round trip restores the take before the queue flushes.
  const data = [
    ...original(visit, run, [ev(visit, run, "td_playback", "started", 9, { ms: ORIGINAL_MS, player: "media" })]),
    ...cacheHit(visit, run, 9),
  ];
  for (const events of orders(data)) {
    const first = rowFor(voiceLatency(events), "none");
    assert.equal(first.start.n, 0);
    assert.equal(first.start.max, null);
    assert.deepEqual(first.start.players, { device: 0, web_audio: 0, media: 0, stream: 0 });
  }
});

test("a blocked first play is not rescued by a replay batched with its restore", () => {
  const visit = randomUUID(), run = randomUUID();
  const data = [
    ...original(visit, run, [ev(visit, run, "td_playback", "blocked", 2, { player: "media" })]),
    ...cacheHit(visit, run, 9),
  ];
  for (const events of orders(data)) {
    const first = rowFor(voiceLatency(events), "none");
    assert.equal(first.start.n, 0);
    assert.equal(first.raw_starts, 0);
    assert.equal(first.runs_with_start, 0);
    assert.equal(first.blocked_without_start, 1);
  }
});

test("a replay blocked in the restore batch does not mark a played take as blocked", () => {
  const visit = randomUUID(), run = randomUUID();
  const data = [
    ...original(visit, run, [ev(visit, run, "td_playback", "started", 2, { ms: ORIGINAL_MS, player: "media" })]),
    ...cacheHit(visit, run, 9, ["blocked", { player: "web_audio" }]),
  ];
  for (const events of orders(data)) {
    const first = rowFor(voiceLatency(events), "none");
    assert.deepEqual([first.start.n, first.start.p50, first.blocked_without_start], [1, ORIGINAL_MS, 0]);
  }
});

test("a second restore batch cannot reopen the window closed by the first", () => {
  const visit = randomUUID(), run = randomUUID();
  const data = [
    ...original(visit, run, [ev(visit, run, "td_playback", "blocked", 2, { player: "media" })]),
    ...cacheHit(visit, run, 9),
    ...cacheHit(visit, run, 15, ["started", { ms: RESTORED_MS + 4, player: "web_audio" }]),
  ];
  for (const events of orders(data)) {
    const r = voiceLatency(events);
    const first = rowFor(r, "none");
    assert.deepEqual([first.start.n, first.raw_starts, first.blocked_without_start], [0, 0, 1]);
    assert.equal(rowFor(r, "cached").runs, 2);
    assert.equal(rowFor(r, "cached").start.n, 0);
  }
});
