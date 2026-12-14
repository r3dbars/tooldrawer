import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceCoverage } from "../scripts/analytics/voice-coverage.mjs";
import { example } from "../scripts/agent-report.mjs";

const BASE = Date.parse("2026-12-14T20:00:00Z");
const BUILD = "panel-7f3a2c1";

function take({ visit = randomUUID(), run = randomUUID(), at = 0, build = BUILD, release = "deadbeef" } = {}) {
  const rows = [];
  const add = (event, action, extra = {}, offset = rows.length) => {
    const row = {
      event, uuid: randomUUID(), distinct_id: visit,
      timestamp: new Date(BASE + (at + offset) * 1000).toISOString(),
      properties: { tool: "voice", surface: "panel", release, run, action, ...(build && { app_build: build }), ...extra },
    };
    rows.push(row);
    return row;
  };
  add("td_run_started", "script");
  add("td_run_finished", "ready", { ms: 420 });
  add("td_playback", "started", { ms: 500, player: "web_audio" });
  add("td_export", "host_confirmed");
  return { rows, add, visit, run };
}

test("a complete take with a panel build is fully covered and clean", () => {
  const r = voiceCoverage(take().rows);
  assert.deepEqual(r.runs, { started: 1, finished: 1, played: 1, exported: 1, app_build: 1 });
  assert.deepEqual(r.coverage, { finished: 1, played: 1, exported: 1, app_build: 1 });
  assert.ok(Object.values(r.data_quality).every(n => n === 0));
  assert.deepEqual(r.events, { accepted: 4, invalid: 0, duplicate_events: 0 });
});

test("each data-quality counter catches its own problem without double counting", () => {
  const good = take();
  const rows = [...good.rows];

  // Missing run: run-scoped rows with no run or a malformed one.
  const missing = take();
  missing.rows[2].properties.run = undefined;
  missing.rows[3].properties.run = "not-a-run";
  rows.push(missing.rows[2], missing.rows[3]);

  // Orphan play: no start for the run, or timestamped before its start.
  const orphan = take();
  rows.push(orphan.rows[2]);
  const early = take({ at: 100 });
  early.add("td_playback", "paused", {}, -5);
  rows.push(...early.rows);

  // Duplicate finishes: one redelivered under a new uuid, one contradictory.
  const twice = take({ at: 200 });
  twice.add("td_run_finished", "ready", { ms: 420 }, 1);
  const conflict = take({ at: 300 });
  conflict.add("td_run_finished", "failed", {}, 1);
  rows.push(...twice.rows, ...conflict.rows);

  // Unmatched exports: an unknown run, and a known run crossed into another visit.
  rows.push(take().rows[3]);
  const crossed = take({ run: good.run });
  rows.push(crossed.rows[3]);

  // Missing or conflicting app_build.
  const none = take({ at: 400, build: null });
  const unknown = take({ at: 500, build: "unknown" });
  const mixed = take({ at: 600 });
  mixed.rows[1].properties.app_build = "panel-0000001";
  rows.push(...none.rows, ...unknown.rows, ...mixed.rows);

  // A redelivered uuid and a non-voice row change nothing.
  rows.push(good.rows[3], { ...good.rows[0], uuid: randomUUID(), properties: { ...good.rows[0].properties, tool: "redact" } });

  const r = voiceCoverage(rows);
  assert.deepEqual(r.data_quality, {
    missing_run: 2,
    orphan_play: 2,
    orphan_finishes: 0,
    unmatched_exports: 2,
    repeated_starts: 0,
    duplicate_finishes: 2,
    conflicting_finishes: 1,
    missing_app_build: 2,
    conflicting_app_build: 1,
  });
  assert.equal(r.events.duplicate_events, 1);
  // good, early, twice, conflict, none, unknown, mixed
  assert.equal(r.runs.started, 7);
  assert.equal(r.runs.finished, 5);
  assert.equal(r.runs.app_build, 4);
  assert.equal(r.coverage.finished, 0.714);
});

test("repeated starts and orphan endings are counted, and invalid rows are excluded", () => {
  const t = take();
  t.add("td_run_started", "script", {}, 0);
  const lone = take();
  const rows = [...t.rows, lone.rows[1],
    { ...lone.rows[2], uuid: randomUUID(), properties: { ...lone.rows[2].properties, action: "wiggle" } },
    { ...lone.rows[3], uuid: randomUUID(), timestamp: "yesterday" }];
  const r = voiceCoverage(rows);
  assert.equal(r.data_quality.repeated_starts, 1);
  assert.equal(r.data_quality.orphan_finishes, 1);
  assert.equal(r.events.invalid, 2);
  assert.equal(r.runs.started, 1);
  assert.equal(r.runs.finished, 1);
});

test("the agent-report example has no playback and no panel build yet", () => {
  const r = voiceCoverage(example());
  assert.deepEqual(r.runs, { started: 1, finished: 1, played: 0, exported: 1, app_build: 0 });
  assert.equal(r.data_quality.missing_app_build, 1);
  assert.equal(r.data_quality.unmatched_exports, 0);
});

test("output carries no ids, builds or free text, and bad input fails closed", () => {
  const canary = "private-canary-5531";
  const t = take({ build: canary });
  t.rows[0].properties.script = canary;
  const orphan = take({ build: canary });
  const r = voiceCoverage([...t.rows, orphan.rows[2], orphan.rows[3]]);
  const text = JSON.stringify(r);
  assert.doesNotMatch(text, /private-canary|[0-9a-f]{8}-[0-9a-f]{4}-|deadbeef|2026-12-14/);
  assert.equal(r.runs.app_build, 1);
  assert.throws(() => voiceCoverage({ results: t.rows }), TypeError);
  assert.equal(voiceCoverage([]).coverage.finished, null);
});
