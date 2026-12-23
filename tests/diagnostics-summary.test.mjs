import test from "node:test";
import assert from "node:assert/strict";
import {
  diagnosticsQuery, diagnosticRows, diagnosticsSummary, diagnosticFindings, example, LABELS, COLUMNS, MAX_ROWS,
} from "../scripts/analytics/diagnostics-summary.mjs";
import { exportQuery, exportScope } from "../scripts/analytics/export.mjs";
import { report, example as reportExample } from "../scripts/agent-report.mjs";
import { eventSchema } from "../src/worker/observability.js";
import { BASIC_FIELD_SET } from "../src/telemetry/basic.js";
import { COHORT_KEYS } from "../scripts/loop/contracts.mjs";

// Synthetic aggregate rows. Builds and releases are fictional hex labels.
const BUILD = "0123456789ab", RELEASE = "abc1234";
function row(event, action, extra = {}, events = 1, visits = Math.max(1, Math.ceil(events / 4))) {
  return { ...Object.fromEntries(LABELS.map(k => [k, "none"])), event, action, tool: "transcribe", model_id: "moonshine",
    browser: "firefox", platform: "linux", device_class: "computer", host_app: "browser", app_build: BUILD,
    release: RELEASE, ...extra, events, visits };
}

test("the query is a separate aggregate over the export's windows and exclusions", () => {
  for (const previous of [false, true]) {
    const q = diagnosticsQuery(previous), rows = exportQuery(previous);
    for (const clause of exportScope(previous)) {
      assert.ok(q.includes("AND " + clause), clause);
      assert.ok(rows.includes("AND " + clause), clause);
    }
    assert.match(q, /WHERE event IN \('td_error', 'td_model_load', 'td_panel', 'td_run_started', 'td_run_hidden', 'td_run_closed', 'td_run_interrupted', 'td_capability', 'tooldrawer_local_run', 'td_delivery_failures'\)/);
    assert.doesNotMatch(q, /td_control|err_msg|distinct_id AS|uuid|\$session_id/);
    assert.match(q, /count\(\) AS events, count\(DISTINCT distinct_id\) AS visits/);
    assert.match(q, /GROUP BY `event`, `action`/);
    assert.match(q, new RegExp("LIMIT " + (MAX_ROWS + 1) + "$"));
  }
  assert.match(diagnosticsQuery(true), /INTERVAL 14 DAY[\s\S]*- INTERVAL 7 DAY/);
});

test("every grouped property is a schema field, and basic traffic carries it", () => {
  const { options, binary, numeric } = eventSchema;
  // release comes from the collector, event and action from the envelope.
  for (const key of LABELS.filter(k => !["event", "action", "release"].includes(k))) {
    assert.ok(key in options || binary.has(key) || key in numeric || key === "app_build" || key === "tool", key + " is not in the collector schema");
    assert.ok(BASIC_FIELD_SET.has(key), key + " is not a basic-tier field");
  }
  for (const e of ["td_error", "td_model_load", "td_panel", "td_run_started"]) assert.ok(eventSchema.actions[e.slice(3)], e);
});

test("the reader keeps fixed labels only and rejects incomplete responses", () => {
  const canary = "Private Canary.example.com";
  const { rows, dropped } = diagnosticRows([
    row("td_error", "model_fetch", { err_code: "fetch_failed", err_name: "TypeError", browser: canary, app_build: "nothex" }, 5, 2),
    row("td_error", "not_a_stage", {}, 3),
    row("td_control", "voice.play", {}, 3),
    row("td_panel", "handshake_start", {}, 2, 3),
    row("td_panel", "handshake_start", { fallback: true }, "4", "1"),
  ]);
  assert.equal(dropped, 3);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].browser, "other");
  assert.equal(rows[0].app_build, "other");
  assert.equal(rows[0].err_name, "TypeError");
  assert.equal(rows[1].fallback, "true");
  assert.equal(rows[1].events, 4);
  assert.doesNotMatch(JSON.stringify(rows), /Canary/);

  const cols = COLUMNS;
  const asArrays = diagnosticRows({ columns: cols, results: [cols.map(c => row("td_run_started", "file", {}, 7)[c])] });
  assert.equal(asArrays.rows[0].events, 7);
  const text = "warning: taxonomy\n" + cols.join("|") + "\n" + cols.map(c => {
    const v = row("td_model_load", "start", { backend: "webgpu" }, 9)[c];
    return v === "none" ? "(null)" : v;
  }).join("|");
  const piped = diagnosticRows({ results: text });
  assert.equal(piped.rows[0].backend, "webgpu");
  assert.equal(piped.rows[0].err_code, "none");

  assert.throws(() => diagnosticRows({ results: [], hasMore: true }));
  assert.throws(() => diagnosticRows({ columns: cols, results: [["td_error"]] }));
  assert.throws(() => diagnosticRows(Array.from({ length: MAX_ROWS + 1 }, () => row("td_run_started", "file"))));
});

function windows({ fails = 2, errors = 2, timeouts = 1, fallbacks = 3, fallbackErrors = 0, failVisits } = {}) {
  return [
    row("td_run_started", "file", {}, 300),
    row("td_run_started", "mic", { browser: "safari", platform: "mac" }, 200),
    row("td_model_load", "start", { backend: "webgpu" }, 300),
    row("td_model_load", "start", { backend: "wasm", browser: "safari", platform: "mac" }, 200),
    row("td_model_load", "failed", { backend: "wasm", browser: "safari", platform: "mac", err_code: "hash_mismatch" }, fails, failVisits),
    row("td_error", "model_verify", { backend: "wasm", browser: "safari", platform: "mac", err_code: "hash_mismatch", err_name: "Error" }, errors, failVisits),
    row("td_error", "model_session", { backend: "webgpu", fallback: "true", err_code: "webgpu_oom" }, fallbackErrors),
    row("td_model_load", "fallback", { backend: "wasm", fallback: "true" }, fallbacks),
    row("td_panel", "handshake_start", { host_app: "chatgpt_web", tool: "none" }, 150),
    row("td_panel", "handshake_start", { host_app: "claude_web", tool: "none" }, 150),
    row("td_panel", "handshake_timeout", { host_app: "chatgpt_web", tool: "none" }, timeouts),
  ].filter(r => r.events > 0);
}

test("a rise in model load failures on one browser is flagged with a bound", () => {
  const s = diagnosticsSummary(windows({ fails: 40, errors: 40 }), windows());
  const all = s.overall.find(r => r.metric === "model_load_failure_rate");
  assert.deepEqual(all.current, { count: 40, of: 500, rate: 0.08 });
  assert.deepEqual(all.baseline, { count: 2, of: 500, rate: 0.004 });
  const safari = s.flags.find(f => f.metric === "model_load_failure_rate" && f.cohort.browser === "safari");
  assert.ok(safari, "safari cohort flagged");
  assert.equal(safari.direction, "regressed");
  assert.ok(safari.lower > 0 && safari.upper > safari.lower);
  assert.equal(safari.severity, "high");
  assert.equal(safari.top_codes[0].value, "hash_mismatch");
  assert.match(safari.advice, /browser safari.*hash_mismatch.*npm run qa -- --list/);
  // By error stage, with the model load starts as the denominator.
  const stage = s.flags.find(f => f.metric === "model_load_failure_rate" && f.cohort.stage === "model_verify" && !f.cohort.model);
  assert.equal(stage.current.of, 500);
  assert.ok(s.flags.some(f => f.metric === "error_rate" && f.cohort.browser === "safari"));
  // Cohorts identical to a broader one (every row is transcribe) are folded away.
  assert.ok(!s.flags.some(f => f.cohort.tool === "transcribe" || f.cohort.release === RELEASE));
  assert.ok(s.same_as_broader > 0);
  // Fixed labels and numbers only. Every cohort key is a shared finding dimension.
  for (const f of s.flags) for (const k of Object.keys(f.cohort)) assert.ok(COHORT_KEYS.includes(k), k);
  assert.equal(s.top_errors[0].stage, "model_verify");
  assert.equal(s.top_errors[0].current, 40);
});

test("small, noisy or concentrated moves are not flagged", () => {
  const same = diagnosticsSummary(windows(), windows());
  assert.equal(same.flags.length, 0);
  const small = diagnosticsSummary(windows({ fails: 4, errors: 4 }), windows());
  assert.ok(!small.flags.some(f => f.direction === "regressed"));
  const concentrated = diagnosticsSummary(windows({ fails: 40, errors: 40, failVisits: 1 }), windows());
  assert.ok(!concentrated.flags.some(f => f.metric === "model_load_failure_rate" && f.cohort.browser === "safari"));
  assert.ok(concentrated.watch.some(f => f.reason === "few_visits" && f.cohort.browser === "safari"));
  // Without a baseline there is nothing to compare.
  const alone = diagnosticsSummary(windows({ fails: 40 }));
  assert.equal(alone.flags.length, 0);
  assert.equal(alone.compared, 0);
  assert.equal(alone.overall.find(r => r.metric === "model_load_failure_rate").baseline, null);
});

test("fallback, handshake and improved rates", () => {
  const s = diagnosticsSummary(windows({ fallbacks: 60, timeouts: 30, fallbackErrors: 60 }), windows({ fails: 40, errors: 40 }));
  const fb = s.flags.find(f => f.metric === "gpu_fallback_rate" && !Object.keys(f.cohort).length);
  assert.deepEqual(fb.current, { count: 60, of: 300, rate: 0.2 });
  assert.ok(!s.flags.some(f => f.metric === "gpu_fallback_rate" && f.cohort.backend));
  const hs = s.flags.find(f => f.metric === "handshake_failure_rate" && f.cohort.host_app === "chatgpt_web");
  assert.deepEqual(hs.current, { count: 30, of: 150, rate: 0.2 });
  // GPU errors that fall back to CPU are not counted as errors.
  assert.equal(s.overall.find(r => r.metric === "error_rate").current.count, 2);
  const better = s.flags.find(f => f.metric === "model_load_failure_rate" && f.direction === "improved");
  assert.ok(better && better.upper < 0 && better.severity === "low" && !better.advice);
  assert.equal(s.flags[0].direction, "regressed");
});

test("regressions become shared finding records", () => {
  const s = diagnosticsSummary(windows({ fails: 40, errors: 40, timeouts: 30 }), windows());
  const window = { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" };
  const findings = diagnosticFindings(s, window);
  // One finding per regressed flag, plus one per named cause (fault-signatures.mjs).
  assert.equal(findings.length, s.flags.filter(f => f.direction === "regressed").length + s.causes.length);
  assert.ok(findings.filter(f => f.fault).every(f => f.metric === "fault." + f.fault && f.cohort.stage));
  assert.ok(findings.length > 0);
  const hs = findings.find(f => f.metric === "handshake_failure_rate" && f.cohort.host_app);
  assert.deepEqual(hs.repro, { host_app: "chatgpt_web" });
  assert.ok(findings.every(f => f.id.startsWith("diag.") && f.id.length <= 64));
});

test("the agent report carries the diagnostics summary when given one", () => {
  const { current, baseline } = example();
  const diagnostics = diagnosticsSummary(current, baseline);
  const r = report(reportExample(), undefined, { diagnostics });
  assert.equal(r.diagnostics, diagnostics);
  assert.ok(r.next.some(n => n.startsWith("Model load failures rose")));
  assert.ok(!("diagnostics" in report(reportExample())));
});

test("a rise in runs hidden or closed mid-run on one host app is flagged per run started", () => {
  const runs = ({ hidden = 2, closed = 1 } = {}) => [
    ...windows(),
    row("td_run_started", "script", { host_app: "claude_ios", browser: "other", platform: "ios", device_class: "iphone" }, 200),
    row("td_run_hidden", "load", { host_app: "claude_ios", browser: "other", platform: "ios", device_class: "iphone" }, hidden),
    row("td_run_closed", "load", { host_app: "claude_ios", browser: "other", platform: "ios", device_class: "iphone" }, closed),
  ].filter(r => r.events > 0);
  const s = diagnosticsSummary(runs({ hidden: 50, closed: 30 }), runs());
  const hidden = s.flags.find(f => f.metric === "run_hidden_rate" && f.cohort.host_app === "claude_ios");
  assert.ok(hidden, "the host app's hidden runs are flagged");
  assert.deepEqual(hidden.current, { count: 50, of: 200, rate: 0.25 });
  assert.equal(hidden.direction, "regressed");
  assert.match(hidden.advice, /Runs hidden before they finished rose for host_app claude_ios/);
  assert.ok(s.flags.some(f => f.metric === "run_closed_rate" && f.cohort.host_app === "claude_ios"));
  const findings = diagnosticFindings(s, { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" });
  assert.ok(findings.some(f => f.metric === "run_hidden_rate" && f.repro?.host_app === "claude_ios"));
  // Steady marks fire nothing.
  assert.ok(!diagnosticsSummary(runs(), runs()).flags.some(f => f.metric.startsWith("run_")));
});

// Model, browser and system labels: a failure confined to one value names it.
const W = { from: "2026-12-11T00:00:00Z", to: "2026-12-18T00:00:00Z" };
const KOKORO = { tool: "voice", model_id: "kokoro", model_rev: "kokoro-82m-v1-0-onnx-1939ad2", runtime: "kokoro-js-1-2-1" };

function variantWeek(compactFails) {
  // Half the Kokoro loads read the compact file. Every stage of a load carries its variant, the
  // early ones through the load join; the model error names the load only and is joined too.
  const compact = { ...KOKORO, backend: "wasm", model_variant: "compact" }, original = { ...KOKORO, backend: "wasm", model_variant: "q8" };
  return [
    row("td_run_started", "script", { tool: "voice" }, 600),
    row("td_model_load", "start", compact, 300),
    row("td_model_load", "start", original, 300),
    row("td_model_load", "failed", { ...original, err_code: "session_failed" }, 3),
    row("td_model_load", "failed", { ...compact, err_code: "session_failed" }, compactFails),
    row("td_error", "model_session", { ...compact, err_code: "session_failed", err_name: "Error" }, compactFails),
  ].filter(r => r.events > 0);
}

test("a compact-file failure produces a finding that names the variant", () => {
  assert.ok(diagnosticsQuery().includes("LEFT JOIN ("), "errors and early load stages join their load's labels");
  assert.match(diagnosticsQuery(), /ifNull\(properties\.`model_variant`, ml\.`model_variant`\)/);
  const s = diagnosticsSummary(variantWeek(45), variantWeek(3));
  const flag = s.flags.find(f => f.metric === "model_load_failure_rate" && f.cohort.model_variant === "compact" && !f.cohort.stage);
  assert.ok(flag, "compact cohort flagged: " + JSON.stringify(s.flags.map(f => f.cohort)));
  assert.deepEqual(flag.current, { count: 45, of: 300, rate: 0.15 });
  assert.ok(!s.flags.some(f => f.cohort.model_variant === "q8"));
  // The error stage split names the variant too.
  assert.ok(s.flags.some(f => f.cohort.stage === "model_session" && f.cohort.model_variant === "compact"));
  const findings = diagnosticFindings(s, W);
  const finding = findings.find(f => f.metric === "model_load_failure_rate" && f.cohort.model_variant === "compact");
  assert.ok(finding && finding.direction === "regressed");
  assert.match(finding.id, /model_variant:compact/);
});

test("a compact file that falls back to the original is a rate of its own", () => {
  const week = fallbacks => [
    row("td_model_load", "ready", { ...KOKORO, backend: "webgpu", model_variant: "compact", compact: "used" }, 400 - fallbacks),
    row("td_model_load", "ready", { ...KOKORO, backend: "webgpu", model_variant: "fp32", compact: "hash" }, fallbacks),
    row("td_model_load", "ready", { ...KOKORO, backend: "webgpu", model_variant: "fp32", compact: "cached" }, 200),
    row("td_model_load", "ready", { ...KOKORO, backend: "webgpu", model_variant: "fp32", compact: "off" }, 50),
  ];
  const s = diagnosticsSummary(week(60), week(2));
  const all = s.overall.find(r => r.metric === "compact_fallback_rate");
  assert.deepEqual(all.current, { count: 60, of: 400, rate: 0.15 }, "cached and off loads tried no compact file");
  const flag = s.flags.find(f => f.metric === "compact_fallback_rate");
  assert.ok(flag && flag.direction === "regressed");
  assert.match(flag.advice, /^Compact model files that fell back to the original rose/);
});

test("browser and system versions slice next to what they version; version 0 is unknown", () => {
  const ios = (os_major, extra = {}) => ({ tool: "voice", model_id: "kokoro", browser: "other", major: "0", platform: "ios",
    device_class: "iphone", host_app: "claude_ios", os_major, ...extra });
  const week = fails => [
    row("td_run_started", "script", ios("18"), 300),
    row("td_run_started", "script", ios("26"), 300),
    row("td_model_load", "start", ios("18", { backend: "wasm" }), 300),
    row("td_model_load", "start", ios("26", { backend: "wasm" }), 300),
    row("td_model_load", "failed", ios("26", { backend: "wasm", err_code: "wasm_threads" }), 3),
    row("td_model_load", "failed", ios("18", { backend: "wasm", err_code: "wasm_threads" }), fails),
  ];
  const { rows } = diagnosticRows(week(1));
  assert.equal(rows[0].major, "none", "a webview's browser version 0 is no cohort");
  assert.equal(rows[0].os_major, "18");
  assert.equal(diagnosticRows([row("td_run_started", "file", { os_major: 18, major: 141 })]).rows[0].major, "141");
  assert.equal(diagnosticRows([row("td_run_started", "file", { os_major: "1e3" })]).rows[0].os_major, "other");
  const s = diagnosticsSummary(week(45), week(3));
  const flag = s.flags.find(f => f.metric === "model_load_failure_rate" && f.cohort.os_major);
  assert.deepEqual(flag?.cohort, { platform: "ios", os_major: "18" });
  assert.ok(!s.flags.some(f => "major" in f.cohort));
  for (const f of diagnosticFindings(s, W)) for (const k of Object.keys(f.cohort)) assert.ok(COHORT_KEYS.includes(k), k);
  // A browser version is sliced with its browser.
  const chrome = (major, extra) => ({ browser: "chrome", major, platform: "windows", ...extra });
  const cw = fails => [
    row("td_model_load", "start", chrome("142", { backend: "webgpu" }), 300),
    row("td_model_load", "start", chrome("143", { backend: "webgpu" }), 300),
    row("td_model_load", "fallback", chrome("143", { backend: "wasm", fallback: "true" }), fails),
    row("td_model_load", "fallback", chrome("142", { backend: "wasm", fallback: "true" }), 3),
  ];
  const gpu = diagnosticsSummary(cw(60), cw(3)).flags.find(f => f.metric === "gpu_fallback_rate" && f.cohort.major);
  assert.deepEqual(gpu?.cohort, { browser: "chrome", major: "143" });
});

test("the run export carries model, stage and version labels, joining model labels by load", () => {
  for (const previous of [false, true]) {
    const q = exportQuery(previous);
    for (const k of ["model_id", "stage", "err_code", "load", "major", "os_major"]) assert.match(q, new RegExp("properties\\.`" + k + "` AS `" + k + "`"));
    for (const k of ["model_rev", "model_variant", "runtime"]) assert.ok(q.includes("ifNull(properties.`" + k + "`, ml.`" + k + "`) AS `" + k + "`"), k);
    assert.match(q, /LEFT JOIN \([\s\S]*WHERE event = 'td_model_load' AND properties\.`load` IS NOT NULL[\s\S]*GROUP BY load_id\n\) AS ml ON/);
    // The window count skips the join: one row per load keeps the page rows equal to it.
    assert.doesNotMatch(exportQuery(previous, { count: true }), /JOIN/);
  }
  assert.match(exportQuery(true), /INTERVAL 14 DAY - INTERVAL 1 DAY/);
});

test("only significant diagnostic improvements with intact coverage reach triage", () => {
  const summary = diagnosticsSummary(windows(), windows({ fails: 80 }));
  const better = diagnosticFindings(summary, W).find(f => f.direction === "improved");
  assert.ok(better && better.source === "diagnostics" && better.upper < 0 && better.n > 0);
  summary.coverage.dropped++;
  assert.ok(!diagnosticFindings(summary, W).some(f => f.direction === "improved"));
});
