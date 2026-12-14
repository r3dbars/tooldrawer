import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceLatency, distribution, TAIL_FLOORS } from "../scripts/analytics/voice-latency.mjs";
import { normalizeProperties } from "../scripts/analytics/export.mjs";
import { example } from "../scripts/agent-report.mjs";

let clock = Date.UTC(2026, 11, 14, 20, 0, 0);
const event = (name, visit, props) => ({
  event: name, uuid: randomUUID(), distinct_id: visit, timestamp: new Date(clock += 1000).toISOString(),
  properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", ...props },
});

// One run: start, optional ending, optional playback actions as [action, extra] pairs.
function run({ visit = randomUUID(), start = {}, end = { action: "ready", ms: 900, backend: "webgpu", reused: 0, chunks: 2 },
  playback = [["started", { ms: 400, player: "web_audio" }]], where = {} } = {}) {
  const id = randomUUID();
  const rows = [event("td_run_started", visit, { action: "script", run: id, warm: false, ...where, ...start })];
  if (end) rows.push(event("td_run_finished", visit, { run: id, warm: start.warm ?? false, ...where, ...end }));
  for (const [action, extra] of playback) rows.push(event("td_playback", visit, { action, run: id, ...where, ...extra }));
  return rows;
}

const find = (r, match) => r.rows.filter(row => Object.entries(match).every(([k, v]) => row[k] === v));

test("nearest rank percentiles label tiny tails instead of hiding them", () => {
  const twenty = distribution(Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual([twenty.p50, twenty.p90, twenty.p95, twenty.p99, twenty.max], [10, 18, 19, 20, 20]);
  assert.deepEqual(twenty.beyond, { p90: 2, p95: 1, p99: 0 });
  assert.deepEqual(twenty.tails, { p90: "exploratory", p95: "exploratory", p99: "max" });

  // The 30-navigation table in the field audit: P99 is the slowest load.
  assert.equal(distribution(Array.from({ length: 30 }, (_, i) => i)).tails.p99, "max");

  const hundred = distribution(Array.from({ length: 100 }, (_, i) => 100 - i));
  assert.deepEqual([hundred.p90, hundred.p95, hundred.p99], [90, 95, 99]);
  assert.deepEqual(hundred.tails, { p90: "floor_met", p95: "exploratory", p99: "exploratory" });
  assert.equal(hundred.beyond.p90, 10);

  const thousand = distribution(Array.from({ length: TAIL_FLOORS.p99 }, (_, i) => i));
  assert.deepEqual(thousand.tails, { p90: "floor_met", p95: "floor_met", p99: "floor_met" });
  assert.equal(thousand.beyond.p99, 10);

  const empty = distribution([]);
  assert.deepEqual([empty.n, empty.p50, empty.p99, empty.max], [0, null, null, null]);
  assert.deepEqual(empty.tails, { p90: "no_data", p95: "no_data", p99: "no_data" });
  assert.equal(distribution([7]).tails.p90, "max");
});

test("cohorts split by surface, bounded host, backend, warm and reuse", () => {
  const canary = "private-canary-5521";
  const data = [
    ...run({ end: { action: "ready", ms: 4000, backend: "webgpu", reused: 0, chunks: 6 }, playback: [["started", { ms: 1700, player: "stream" }]] }),
    ...run({ start: { warm: true }, end: { action: "ready", ms: 430, backend: "webgpu", reused: 5, chunks: 6 }, playback: [["started", { ms: 395, player: "stream" }]] }),
    ...run({ start: { warm: true }, end: { action: "ready", ms: 250, backend: "webgpu", reused: 2, chunks: 2 } }),
    ...run({ start: { warm: true }, end: { action: "ready", ms: 3, cache: true, model: "cached" } }),
    ...run({ where: { surface: "web", client: "other" }, end: { action: "ready", ms: 2338, backend: "wasm", reused: 0, chunks: 1 },
      playback: [["started", { ms: 2346, player: "media" }]] }),
    ...run({ where: { client: canary }, end: { action: "ready", ms: 900, backend: canary, reused: 0, chunks: 2 } }),
  ];
  const r = voiceLatency(data);
  assert.equal(r.rows.length, 6);
  const cold = find(r, { surface: "panel", host: "openai", backend: "webgpu", warm: false, reuse: "none" })[0];
  assert.equal(cold.generation.p50, 4000);
  assert.equal(cold.start.p50, 1700);
  assert.equal(cold.start.players.stream, 1);
  assert.equal(find(r, { host: "openai", warm: true, reuse: "partial" })[0].generation.p99, 430);
  assert.equal(find(r, { host: "openai", warm: true, reuse: "full" })[0].generation.n, 1);
  assert.equal(find(r, { reuse: "cached" })[0].backend, null);
  const web = find(r, { surface: "web" })[0];
  assert.deepEqual([web.host, web.backend, web.start.p50, web.start.players.media], ["browser", "wasm", 2346, 1]);
  const unknown = find(r, { surface: "panel", host: null })[0];
  assert.deepEqual([unknown.backend, unknown.runs], [null, 1]);
  assert.doesNotMatch(JSON.stringify(r), /private-canary/);
});

test("timed starts count once per run beside generation, failures and missing endings", () => {
  const visit = randomUUID();
  const data = [
    // An older panel repeated starts for one take. Only the first timed start counts.
    ...run({ visit, playback: [["started", { ms: 918, player: "web_audio" }], ["paused"], ["started", { ms: 40, player: "web_audio" }], ["started", { ms: 35, player: "web_audio" }]] }),
    // Ready but playback was blocked and never started.
    ...run({ visit, end: { action: "ready", ms: 752, backend: "webgpu", reused: 0, chunks: 2 }, playback: [["blocked", { player: "web_audio" }]] }),
    // A start reported without a timing.
    ...run({ visit, end: { action: "ready", ms: 600, backend: "webgpu", reused: 0, chunks: 2 }, playback: [["started", { player: "web_audio" }]] }),
    // Cancelled during generation: an outcome, not a generation time.
    ...run({ visit, end: { action: "cancelled", ms: 1488, backend: "webgpu", reused: 0, chunks: 2 }, playback: [] }),
  ];
  // Deliver the repeated starts out of order. The earliest event still wins.
  const repeated = data.slice(0, 6);
  data.splice(0, 6, repeated[0], repeated[1], repeated[5], repeated[4], repeated[3], repeated[2]);
  // Started, never ended.
  data.push(...run({ visit, start: { warm: true }, end: null, playback: [["started", { ms: 1907, player: "stream" }]] }));

  const r = voiceLatency(data);
  const row = find(r, { host: "openai", backend: "webgpu", warm: false, reuse: "none" })[0];
  assert.equal(row.runs, 4);
  assert.deepEqual(row.outcomes, { ready: 3, empty: 0, cancelled: 1, failed: 0, timeout: 0, blocked: 0, step_complete: 0, incomplete: 0, pending: 0, unresolved: 0 });
  assert.deepEqual([row.generation.n, row.generation.p50, row.generation.max], [3, 752, 900]);
  assert.deepEqual([row.start.n, row.start.p50], [1, 918]);
  assert.deepEqual([row.raw_starts, row.runs_with_start, row.untimed_starts, row.repeated_playback_starts, row.blocked_without_start],
    [4, 2, 1, 1, 1]);

  const open = find(r, { warm: true })[0];
  assert.deepEqual([open.backend, open.reuse, open.outcomes.incomplete, open.generation.n], [null, null, 1, 0]);
  assert.deepEqual([open.start.n, open.start.p50, open.start.players.stream], [1, 1907, 1]);
});

test("duplicates, orphans and contradictory runs go to data quality, not latency", () => {
  const good = run();
  const repeatedStart = run();
  repeatedStart.push({ ...repeatedStart[0], uuid: randomUUID() });
  const twoEndings = run();
  twoEndings.push({ ...twoEndings[1], uuid: randomUUID(), properties: { ...twoEndings[1].properties, action: "failed" } });
  const orphan = run().slice(2);
  const moved = run();
  moved[1].properties.client = "claude";
  const flipped = run({ start: { warm: true } });
  flipped[1].properties.warm = false;
  const unbound = event("td_playback", randomUUID(), { action: "started", ms: 10 });
  const invalid = event("td_run_finished", randomUUID(), { action: "finished", run: randomUUID() });
  const other = event("td_run_finished", randomUUID(), { tool: "transcribe", action: "ready", run: randomUUID(), ms: 5 });

  const r = voiceLatency([...good, good[1], ...repeatedStart, ...twoEndings, ...orphan, ...moved, ...flipped, unbound, invalid, other,
    null, { event: "td_run_started" }]);
  assert.deepEqual(r.excluded, { invalid: 1, duplicate_events: 1, unbound: 1 });
  assert.deepEqual(r.data_quality, { orphan_runs: 1, repeated_run_starts: 1, conflicting_endings: 1, conflicting_cohort: 2 });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].runs, 1);
  assert.equal(r.rows[0].generation.n, 1);
  assert.deepEqual(voiceLatency("not events").rows, []);
});

test("normalized agent-report rows are accepted and no identifiers reach the output", () => {
  const [, , , start, end] = example();
  let r = voiceLatency(example());
  assert.equal(r.rows.length, 1);
  assert.deepEqual([r.rows[0].backend, r.rows[0].warm, r.rows[0].generation.p50], ["wasm", false, 1500]);
  assert.equal(r.rows[0].start.n, 0);

  // Connector exports arrive as strings. The shared normalizer restores numbers and flags.
  const visit = randomUUID(), id = randomUUID();
  const strings = [
    { ...start, distinct_id: visit, properties: normalizeProperties({ release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action: "script", run: id, warm: "true" }) },
    { ...end, distinct_id: visit, properties: normalizeProperties({ release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action: "ready", run: id, warm: "true", ms: "842", backend: "webgpu", reused: "1", chunks: "2" }) },
    { event: "td_playback", uuid: randomUUID(), distinct_id: visit, timestamp: end.timestamp,
      properties: normalizeProperties({ release: "deadbeef", tool: "voice", surface: "panel", client: "openai", action: "started", run: id, ms: "303", player: "web_audio" }) },
  ];
  r = voiceLatency(strings);
  const row = r.rows[0];
  assert.deepEqual([row.host, row.backend, row.warm, row.reuse, row.generation.p50, row.start.p50], ["openai", "webgpu", true, "partial", 842, 303]);
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.doesNotMatch(text, /deadbeef|\d{4}-\d\d-\d\dT/);
});

test("restores, cross-release clocks and tied starts cannot impersonate first-play timings", () => {
  const data = run({playback:[["started",{ms:918}],["started",{ms:40}]]});
  data[3].timestamp = data[2].timestamp;
  for (const events of [data,[...data].reverse()]) assert.equal(voiceLatency(events).rows[0].start.n,0);
  data[3].properties.release = "123abcd";
  assert.equal(voiceLatency(data).rows[0].start.p50,918);
  data[3].properties.release = "deadbeef";
  data[2].event = "td_artifact";
  data[2].properties.action = "restored";
  assert.equal(voiceLatency(data).rows[0].start.n,0);
});

test("web navigation counts each observed route once, including routes without timing", () => {
  const route = event("td_tool_opened",randomUUID(),{surface:"web",action:"route",ttfb_ms:16,mount_ms:107});
  const report = voiceLatency([route,route,event("td_tool_opened",randomUUID(),{surface:"web",action:"route"})]);
  assert.equal(report.web_routes.observed,2);
  assert.equal(report.web_routes.mounted.n,1);
  assert.equal(report.web_routes.ttfb.p50,16);
  assert.equal(report.web_routes.mounted.p50,107);
});
