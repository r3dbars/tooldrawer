import { test } from "node:test";
import assert from "node:assert/strict";
import { regressions } from "../scripts/analytics/regressions.mjs";

let n = 0;
function runs(count, { tool = "upscale", surface = "web", action = "ready", distinct_groups = 20, release = "abc123", ...extra } = {}) {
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
  assert.equal(r.tool, "upscale");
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
    ...runs(990, { tool: "cutout" }),
    ...runs(10, { tool: "cutout", action: "timeout" }),
    ...runs(38, { tool: "clean-audio" }),
    ...runs(2, { tool: "clean-audio", action: "blocked" }),
  ];
  const current = [
    ...runs(900, { tool: "cutout" }),
    ...runs(100, { tool: "cutout", action: "timeout" }),
    ...runs(28, { tool: "clean-audio" }),
    ...runs(12, { tool: "clean-audio", action: "blocked" }),
  ];
  const report = regressions(current, baseline);
  const order = [...report.regressions, ...report.watch].map((r) => r.tool);
  assert.equal(report.regressions[0].tool, "cutout");
  assert.ok(order.includes("clean-audio"));
  // clean-audio rose 25 points on 40 runs; cutout rose 9 points on 1000 runs.
  const clip = [...report.regressions, ...report.watch].find((r) => r.tool === "clean-audio");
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
    { event: "td_run_started", uuid: "x", distinct_id: "v", properties: { tool: "upscale", surface: "web" } },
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

// Cohorts: web and panel runs sliced by the labels basic diagnostics carry.
import { COHORT_KEYS, LABEL } from "../scripts/loop/contracts.mjs";
import { COHORT_DIMENSIONS, COHORT_SPECS } from "../scripts/analytics/regressions.mjs";
import { columns } from "../scripts/analytics/export.mjs";
import { BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { eventSchema } from "../src/worker/observability.js";

const iphone = { host_app: "claude_ios", platform: "ios", device_class: "iphone", os_major: 18, browser: "safari", client: "claude" };
const laptop = { host_app: "browser", platform: "mac", device_class: "computer", os_major: 15, browser: "chrome" };

test("cohort dimensions are COHORT_KEYS that the export carries and the schema accepts", () => {
  for (const d of COHORT_DIMENSIONS) {
    assert.ok(COHORT_KEYS.includes(d), d);
    assert.ok(columns.includes(d), d + " missing from the export");
    assert.ok(Object.hasOwn(eventSchema.options, d) || Object.hasOwn(eventSchema.numeric, d), d);
  }
  // Every dimension but model is in basic diagnostics, which are on by default.
  assert.deepEqual(COHORT_DIMENSIONS.filter((d) => !BASIC_FIELD_SET.has(d)), ["model"]);
  for (const spec of COHORT_SPECS) assert.ok(spec.length <= 2 && spec.every((d) => d === "tool" || COHORT_DIMENSIONS.includes(d)), spec.join());
});

test("finds a failure rise confined to one host app that the tool-wide rate hides", () => {
  // Panel runs for caption mix two hosts. Only claude_ios fails more often.
  const desktop = { surface: "panel", ...laptop, host_app: "claude_desktop", client: "claude" };
  const baseline = [
    ...runs(4900, desktop),
    ...runs(100, { ...desktop, action: "failed" }),
    ...runs(190, { surface: "panel", ...iphone }),
    ...runs(10, { surface: "panel", ...iphone, action: "failed" }),
  ];
  const current = [
    ...runs(4900, desktop),
    ...runs(100, { ...desktop, action: "failed" }),
    ...runs(170, { surface: "panel", ...iphone }),
    ...runs(30, { surface: "panel", ...iphone, action: "failed", problem: "compile", backend: "wasm" }),
  ];
  const report = regressions(current, baseline);
  // 2.1% → 2.5% overall is within noise for the tool, so the tool-wide view misses it.
  assert.deepEqual(report.regressions, []);
  const top = report.cohorts.regressions;
  assert.ok(top.length >= 1);
  // claude_ios, ios 18, iphone and safari slice out the same runs: one entry, the rest aliases,
  // led by the tool-scoped host cohort.
  assert.equal(top.length, 1);
  assert.deepEqual(top[0].cohort, { tool: "upscale", host_app: "claude_ios" });
  assert.deepEqual(top[0].dimensions, ["tool", "host_app"]);
  for (const alias of [{ host_app: "claude_ios" }, { platform: "ios" }, { tool: "upscale", device_class: "iphone" }])
    assert.ok(top[0].aliases.some((c) => JSON.stringify(c) === JSON.stringify(alias)), JSON.stringify(alias));
  // ios × 18 holds every iOS run, so it is a repeat of platform ios, not an alias.
  assert.ok(!top[0].aliases.some((c) => "os_major" in c));
  for (const c of top[0].aliases) for (const [k, v] of Object.entries(c)) assert.ok(COHORT_KEYS.includes(k) && LABEL.test(v));
  for (const f of top) {
    assert.equal(f.kind, "failed");
    assert.deepEqual(f.current, { runs: 200, count: 30, rate: 0.15, distinct_groups: 20 });
    assert.ok(f.lowerBound > 0 && f.lowerBound < f.increase && f.increase < f.upperBound);
    for (const [k, v] of Object.entries(f.cohort)) assert.ok(COHORT_KEYS.includes(k) && LABEL.test(v), k + "=" + v);
    assert.match(f.advice, /synthetic input/);
    assert.doesNotMatch(f.advice, /visitor-/);
  }
  // Ranked by lower bound, then a stable order.
  for (let i = 1; i < top.length; i++) assert.ok(top[i - 1].lowerBound >= top[i].lowerBound);
  // Laptop cohorts did not move.
  assert.ok(![...top, ...report.cohorts.watch].some((f) => f.cohort.host_app === "claude_desktop" || f.cohort.device_class === "computer"));
  assert.ok(report.cohorts.tests >= report.cohorts.compared);
  assert.doesNotMatch(JSON.stringify(report), /visitor-|"u-\d/);
});

test("a cohort that holds every run of its parent is a repeat, not a second finding", () => {
  // Every caption run is on one host, so tool × host_app repeats tool × surface.
  const baseline = [...runs(195, laptop), ...runs(5, { ...laptop, action: "failed" })];
  const current = [...runs(160, laptop), ...runs(40, { ...laptop, action: "failed" })];
  const report = regressions(current, baseline);
  assert.equal(report.regressions.length, 1);
  assert.deepEqual(report.regressions[0].cohort, { tool: "upscale", surface: "web" });
  assert.deepEqual(report.cohorts.regressions, []);
  assert.equal(report.cohorts.compared, 0);
  assert.ok(report.cohorts.repeats > 0);
});

test("cohorts keep the minimums, drop unknown labels and cap their output", () => {
  // Too few runs per host in one window.
  const small = regressions(
    [...runs(20, { ...iphone, action: "failed" }), ...runs(200, laptop)],
    [...runs(20, iphone), ...runs(200, laptop)],
  );
  assert.ok(!small.cohorts.regressions.some((f) => f.cohort.host_app === "claude_ios"));
  // Values outside the schema or the label rule never become a cohort.
  const odd = { host_app: "Someone's iPhone", platform: "ios", device_class: "iphone", os_major: 1000, browser: "safari" };
  const report = regressions(
    [...runs(100, { ...odd, tool: "cutout" }), ...runs(100, { ...odd, tool: "cutout", action: "failed" }), ...runs(200, { tool: "cutout", ...laptop })],
    [...runs(200, { ...odd, tool: "cutout" }), ...runs(200, { tool: "cutout", ...laptop })],
  );
  const all = [...report.cohorts.regressions, ...report.cohorts.watch];
  assert.ok(all.length);
  assert.ok(all.every((f) => f.cohort.host_app !== "Someone's iPhone" && f.cohort.os_major !== "1000"));
  const capped = regressions(
    [...runs(100, { ...odd, tool: "cutout" }), ...runs(100, { ...odd, tool: "cutout", action: "failed" }), ...runs(200, { tool: "cutout", ...laptop })],
    [...runs(200, { ...odd, tool: "cutout" }), ...runs(200, { tool: "cutout", ...laptop })],
    { maxCohorts: 1 },
  );
  assert.equal(capped.cohorts.regressions.length, 1);
  assert.equal(capped.cohorts.capped, Math.max(0, report.cohorts.regressions.length - 1) + Math.max(0, report.cohorts.watch.length - 1));
  // Basic events send os_major as a number, connector rows as text: the same cohort.
  const asText = (rows) => rows.map((e) => ({ ...e, properties: { ...e.properties, os_major: String(e.properties.os_major) } }));
  const older = runs(200, { surface: "panel", ...iphone, os_major: 17 });
  const cur = [...runs(160, { surface: "panel", ...iphone }), ...runs(40, { surface: "panel", ...iphone, action: "failed" }), ...runs(400, { surface: "panel", ...laptop }), ...older];
  const base = [...runs(195, { surface: "panel", ...iphone }), ...runs(5, { surface: "panel", ...iphone, action: "failed" }), ...runs(400, { surface: "panel", ...laptop }), ...older];
  const strip = (r) => JSON.stringify(r).replace(/"u-\d+"/g, "");
  assert.equal(strip(regressions(asText(cur), asText(base)).cohorts), strip(regressions(cur, base).cohorts));
  assert.ok(regressions(cur, base).cohorts.regressions.some((f) => f.cohort.os_major === "18" && f.cohort.platform === "ios"));
});

test("test traffic stays out of every cohort", () => {
  const baseline = [...runs(195, iphone), ...runs(5, { ...iphone, action: "failed" }), ...runs(200, laptop)];
  const clean = [...runs(195, iphone), ...runs(5, { ...iphone, action: "failed" }), ...runs(200, laptop)];
  const qa = runs(300, { ...iphone, action: "failed" }).map((e) => ({ ...e, timestamp: "2026-12-14T21:32:00Z" }));
  const debug = runs(300, { ...iphone, action: "failed", debug: true });
  const audit = runs(300, { ...iphone, action: "failed", audit_release: "abc1234" });
  const report = regressions([...clean, ...qa, ...debug, ...audit], baseline);
  assert.deepEqual(report.regressions, []);
  assert.deepEqual(report.cohorts.regressions, []);
});

test("a failure rise confined to one model variant names the variant, past the packed key", () => {
  // Voice runs on one laptop setup; half read the compact Kokoro file. Only those fail more often.
  const kokoro = { tool: "voice", ...laptop, backend: "webgpu", gpu_vendor: "apple", model_rev: "kokoro-82m-v1-0-onnx-1939ad2", runtime: "kokoro-js-1-2-1" };
  const week = (fails) => [
    ...runs(2900, { ...kokoro, model_variant: "fp32" }),
    ...runs(100, { ...kokoro, model_variant: "fp32", action: "failed" }),
    ...runs(300 - fails, { ...kokoro, model_variant: "compact" }),
    ...runs(fails, { ...kokoro, model_variant: "compact", action: "failed" }),
  ];
  const report = regressions(week(45), week(10));
  const top = report.cohorts.regressions;
  assert.ok(top.length >= 1, JSON.stringify(report.cohorts));
  assert.deepEqual(top[0].cohort, { tool: "voice", model_variant: "compact" });
  assert.deepEqual(top[0].current, { runs: 300, count: 45, rate: 0.15, distinct_groups: 20 });
  assert.ok(!top.some((f) => f.cohort.model_variant === "fp32"));
  // The model labels are cohort keys the export carries.
  for (const d of ["model_rev", "model_variant", "runtime"]) assert.ok(COHORT_DIMENSIONS.includes(d) && columns.includes(d), d);
});
