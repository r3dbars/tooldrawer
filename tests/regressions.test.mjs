import { test } from "node:test";
import assert from "node:assert/strict";
import { regressions } from "../scripts/analytics/regressions.mjs";

let n = 0;
function runs(count, { tool = "caption", surface = "web", action = "ready", distinct_groups = 20, release = "abc123", ...extra } = {}) {
  return Array.from({ length: count }, (_, i) => ({
    event: "td_run_finished",
    uuid: `u-${++n}`,
    timestamp: "2026-12-01T00:00:00Z",
    distinct_id: `visitor-${i % distinct_groups}`,
    properties: { tool, surface, action, release, ...extra },
  }));
}

test("ranks a clear failure increase and keeps identifiers out of the report", () => {
  const baseline = [...runs(195), ...runs(5, { action: "failed" })];
  const current = [...runs(160), ...runs(40, { action: "failed", problem: "compile", browser: "safari" })];
  const report = regressions(current, baseline);
  assert.equal(report.regressions.length, 1);
  const [r] = report.regressions;
  assert.equal(r.tool, "caption");
  assert.equal(r.surface, "web");
  assert.equal(r.kind, "failed");
  assert.deepEqual(r.current, { runs: 200, count: 40, rate: 0.2, distinct_groups: 20 });
  assert.deepEqual(r.baseline, { runs: 200, count: 5, rate: 0.025 });
  assert.ok(r.lowerBound > 0 && r.lowerBound < r.increase);
  assert.deepEqual(r.problems, [{ value: "compile", count: 40 }]);
  assert.match(r.advice, /npm run qa -- --list/);
  assert.match(r.advice, /compile/);
  assert.match(r.advice, /safari/);
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /visitor-|"u-\d/);
});

test("ranks by confidence lower bound, not raw increase", () => {
  const baseline = [
    ...runs(990, { tool: "redact" }),
    ...runs(10, { tool: "redact", action: "timeout" }),
    ...runs(38, { tool: "clip" }),
    ...runs(2, { tool: "clip", action: "blocked" }),
  ];
  const current = [
    ...runs(900, { tool: "redact" }),
    ...runs(100, { tool: "redact", action: "timeout" }),
    ...runs(28, { tool: "clip" }),
    ...runs(12, { tool: "clip", action: "blocked" }),
  ];
  const report = regressions(current, baseline);
  const order = [...report.regressions, ...report.watch].map((r) => r.tool);
  assert.equal(report.regressions[0].tool, "redact");
  assert.ok(order.includes("clip"));
  // clip rose 25 points on 40 runs; redact rose 9 points on 1000 runs.
  const clip = [...report.regressions, ...report.watch].find((r) => r.tool === "clip");
  assert.ok(clip.increase > report.regressions[0].increase);
});

test("does not compare groups below the sample or group minimums", () => {
  const report = regressions(
    [...runs(10), ...runs(10, { action: "failed" })],
    runs(20),
  );
  assert.equal(report.compared, 0);
  assert.equal(report.skipped, 1);
  assert.deepEqual(report.regressions, []);
  const fewGroupIds = regressions(
    [...runs(100, { distinct_groups: 3 }), ...runs(50, { action: "failed", distinct_groups: 3 })],
    runs(150, { distinct_groups: 3 }),
  );
  assert.equal(fewGroupIds.compared, 0);
});

test("keeps surfaces apart and ignores local, duplicate and unrelated events", () => {
  const failing = runs(30, { surface: "panel", action: "failed" });
  const current = [
    ...runs(170, { surface: "panel" }),
    ...failing,
    ...failing, // duplicate export rows
    ...runs(200, { surface: "web" }),
    ...runs(500, { action: "failed", release: "local" }),
    { event: "td_run_started", uuid: "x", distinct_id: "v", properties: { tool: "caption", surface: "web" } },
  ];
  const baseline = [...runs(200, { surface: "panel" }), ...runs(200, { surface: "web" })];
  const report = regressions(current, baseline);
  assert.equal(report.regressions.length, 1);
  assert.equal(report.regressions[0].surface, "panel");
  assert.equal(report.regressions[0].current.count, 30);
  assert.equal(report.regressions[0].current.runs, 200);
});

test("a rise driven by one temporary group is a watch item", () => {
  const current = [...runs(160), ...runs(40, { action: "blocked", distinct_groups: 1 })];
  const report = regressions(current, runs(200));
  assert.deepEqual(report.regressions, []);
  assert.equal(report.watch[0].reason, "concentrated_in_one_group");
});

const as = (rows, distinct_id) => rows.map((e) => ({ ...e, distinct_id }));

test("the one-group check measures the rise over the baseline rate, not all failures", () => {
  const voice = { tool: "voice", surface: "panel" };
  const spread = () => [...runs(240, voice), ...runs(60, { ...voice, action: "failed" })];
  // Without the one visit, the current window matches the baseline exactly.
  const oneVisit = regressions([...spread(), ...as(runs(55, { ...voice, action: "failed" }), "visitor-x")], spread());
  assert.deepEqual(oneVisit.regressions, []);
  assert.equal(oneVisit.watch[0].reason, "concentrated_in_one_group");
  // A heavy visit at the baseline rate holds most failures but none of the rise.
  const heavy = [...as(runs(900, voice), "visitor-x"), ...as(runs(100, { ...voice, action: "failed" }), "visitor-x")];
  const widespread = regressions(
    [...heavy, ...runs(120, voice), ...runs(80, { ...voice, action: "failed" })],
    [...runs(1800, voice), ...runs(200, { ...voice, action: "failed" })],
  );
  assert.equal(widespread.regressions.length, 1);
  assert.equal(widespread.regressions[0].current.count, 180);
});

test("failures without a group id count as one group", () => {
  const anonymous = runs(38, { action: "failed" }).map(({ distinct_id, ...e }) => e);
  const report = regressions([...runs(160), ...runs(2, { action: "failed" }), ...anonymous], runs(200));
  assert.deepEqual(report.regressions, []);
  assert.equal(report.watch[0].reason, "concentrated_in_one_group");
});

test("joins starts to endings in any order and counts each open run once", () => {
  const run = (i, ending) => {
    const started = {
      event: "td_run_started",
      uuid: `u-${++n}`,
      distinct_id: `visitor-${i % 20}`,
      properties: { tool: "voice", surface: "panel", action: "script", release: "abc123", run: `run-${n}` },
    };
    if (!ending) return [started, started, { ...started, uuid: `u-${++n}` }];
    return [{ ...started, event: "td_run_finished", uuid: `u-${++n}`, properties: { ...started.properties, action: ending } }, started];
  };
  const window = (ready, open) => [
    ...Array.from({ length: ready }, (_, i) => run(i, "ready")),
    ...Array.from({ length: open }, (_, i) => run(i)),
  ].flat();
  const report = regressions(window(160, 40), window(200, 0));
  assert.equal(report.regressions.length, 1);
  assert.equal(report.regressions[0].kind, "unfinished");
  assert.deepEqual(report.regressions[0].current, { runs: 200, count: 40, rate: 0.2, distinct_groups: 20 });
});

test("small noise stays out of regressions", () => {
  const current = [...runs(193), ...runs(7, { action: "failed" })];
  const baseline = [...runs(195), ...runs(5, { action: "failed" })];
  const report = regressions(current, baseline);
  assert.deepEqual(report.regressions, []);
  assert.equal(report.watch[0].reason, "within_noise");
});

test("MCP tool errors count as failures, validation errors do not", () => {
  const call = (i, props) => ({
    event: "$mcp_tool_call",
    uuid: `m-${++n}`,
    distinct_id: `s-${i % 20}`,
    properties: { surface: "mcp", $mcp_tool_name: "transcribe_audio", ...props },
  });
  const ok = (k) => Array.from({ length: k }, (_, i) => call(i, { $mcp_is_error: false }));
  const err = (k, type) => Array.from({ length: k }, (_, i) => call(i, { $mcp_is_error: true, $mcp_error_type: type }));
  const report = regressions([...ok(150), ...err(50, "internal"), ...err(300, "validation")], ok(200));
  assert.equal(report.regressions.length, 1);
  assert.deepEqual(report.regressions[0].current, { runs: 200, count: 50, rate: 0.25, distinct_groups: 20 });
  assert.match(report.regressions[0].advice, /MCP server/);
});

test("tolerates empty and malformed input", () => {
  assert.deepEqual(regressions(undefined, null).regressions, []);
  assert.equal(regressions([null, {}, { properties: 3 }], []).compared, 0);
});
