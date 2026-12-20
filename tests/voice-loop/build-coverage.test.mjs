import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { voiceCoverage } from "../../scripts/analytics/voice-coverage.mjs";

const T0 = Date.parse("2026-12-14T20:00:00Z");
const BUILD_A = "panel-1111111";
const BUILD_B = "panel-2222222";

// A normalized row. `build` undefined omits app_build entirely.
function row(visit, run, event, action, second, build) {
  return {
    event, uuid: randomUUID(), distinct_id: visit,
    timestamp: new Date(T0 + 1000 * second).toISOString(),
    properties: { tool: "voice", surface: "panel", release: "deadbeef", run, action,
      ...(build !== undefined && { app_build: build }) },
  };
}

// A complete take: start, finish, playback start. builds = [start, finish, play].
function take(visit, builds, offset = 0) {
  const run = randomUUID();
  return [
    row(visit, run, "td_run_started", "script", offset, builds[0]),
    row(visit, run, "td_run_finished", "ready", offset + 1, builds[1]),
    row(visit, run, "td_playback", "started", offset + 2, builds[2]),
  ];
}

const noLeak = (r) => {
  const text = JSON.stringify(r);
  for (const b of [BUILD_A, BUILD_B]) assert.ok(!text.includes(b), `output leaks ${b}`);
};

test("two runs in one visit on different builds each count as covered, not conflicting", () => {
  const visit = randomUUID();
  const r = voiceCoverage([
    ...take(visit, [BUILD_A, BUILD_A, BUILD_A], 0),
    // The panel reloaded onto a new build later in the same visit.
    ...take(visit, [BUILD_B, BUILD_B, BUILD_B], 10),
  ]);
  assert.deepEqual(r.runs, { started: 2, finished: 2, played: 2, exported: 0, app_build: 2 });
  assert.equal(r.coverage.app_build, 1);
  assert.equal(r.data_quality.conflicting_app_build, 0);
  assert.equal(r.data_quality.missing_app_build, 0);
  noLeak(r);
});

test("a run with no usable build counts as missing, including builds seen only on orphan rows", () => {
  const visit = randomUUID();
  const orphanOnly = randomUUID();
  const r = voiceCoverage([
    ...take(visit, [undefined, undefined, undefined], 0),
    ...take(visit, ["unknown", "UNKNOWN", null], 10),
    ...take(visit, ["", "-leading-dash", "has space"], 20),
    // The only build arrives on a finish timestamped before its start, so it does not count.
    row(visit, orphanOnly, "td_run_finished", "ready", 29, BUILD_A),
    row(visit, orphanOnly, "td_run_started", "script", 30),
    // A build on any matched row is enough.
    ...take(visit, [undefined, undefined, BUILD_A], 40),
  ]);
  assert.equal(r.runs.started, 5);
  assert.equal(r.data_quality.missing_app_build, 4);
  assert.equal(r.data_quality.conflicting_app_build, 0);
  assert.equal(r.data_quality.orphan_finishes, 1);
  assert.equal(r.runs.app_build, 1);
  assert.equal(r.coverage.app_build, 0.2);
  noLeak(r);
});

test("two builds inside a single run count as conflicting and never as covered", () => {
  const visit = randomUUID();
  const r = voiceCoverage([
    // Start and playback disagree.
    ...take(visit, [BUILD_A, undefined, BUILD_B], 0),
  ]);
  // The conflict affects build coverage only; the take still finished and played.
  assert.deepEqual(r.runs, { started: 1, finished: 1, played: 1, exported: 0, app_build: 0 });
  assert.equal(r.data_quality.conflicting_app_build, 1);
  assert.equal(r.data_quality.missing_app_build, 0);
  assert.equal(r.coverage.app_build, 0);
  noLeak(r);

  // A different build on an orphan row of the same run is ignored, not a conflict.
  const run = randomUUID();
  const clean = voiceCoverage([
    row(visit, run, "td_playback", "started", 0, BUILD_B),
    row(visit, run, "td_run_started", "script", 1, BUILD_A),
    row(visit, run, "td_run_finished", "ready", 2, BUILD_A),
  ]);
  assert.equal(clean.data_quality.conflicting_app_build, 0);
  assert.equal(clean.data_quality.orphan_play, 1);
  assert.equal(clean.runs.app_build, 1);
});
