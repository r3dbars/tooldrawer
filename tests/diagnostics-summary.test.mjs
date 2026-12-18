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
  return { ...Object.fromEntries(LABELS.map(k => [k, "none"])), event, action, tool: "transcribe", model_id: "whisper",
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
    assert.match(q, /WHERE event IN \('td_error', 'td_model_load', 'td_panel', 'td_run_started'\)/);
    assert.doesNotMatch(q, /td_control|err_msg|distinct_id AS|uuid|\$session_id/);
    assert.match(q, /count\(\) AS events, count\(DISTINCT distinct_id\) AS visits/);
    assert.match(q, /GROUP BY `event`, `action`/);
    assert.match(q, new RegExp("LIMIT " + (MAX_ROWS + 1) + "$"));
  }
  assert.match(diagnosticsQuery(true), /INTERVAL 14 DAY[\s\S]*- INTERVAL 7 DAY/);
});

test("every grouped property is a schema field, and basic traffic carries it", () => {
  const { options, binary } = eventSchema;
  // release comes from the collector, event and action from the envelope.
  for (const key of LABELS.filter(k => !["event", "action", "release"].includes(k))) {
    assert.ok(key in options || binary.has(key) || key === "app_build" || key === "tool", key + " is not in the collector schema");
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
  assert.equal(findings.length, s.flags.filter(f => f.direction === "regressed").length);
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
