import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { health, diagnostics, ttfv, MODEL_FUNNEL, MCP_ARG_KEYS } from "../scripts/app-health.mjs";
import { QA_WINDOWS, outsideQa } from "../scripts/analytics/voice-dashboard.mjs";
import { example, report } from "../scripts/agent-report.mjs";
import { exportQuery } from "../scripts/analytics/export.mjs";
import { DIAGNOSTIC_EVENTS } from "../scripts/analytics/diagnostic-events.mjs";
import { reconcileSentry, sentryExpected } from "../scripts/analytics/sentry-receipts.mjs";
import { handoffs } from "../scripts/analytics/handoffs.mjs";
import { voiceSummary } from "../scripts/analytics/voice.mjs";
import { voiceOutcomes } from "../scripts/analytics/voice-outcomes.mjs";
import { eventSchema } from "../src/worker/observability.js";
import { MODEL_STAGES, PANEL_ACTIONS, PANEL_MODES } from "../src/telemetry/vocab.js";

const sql = name => diagnostics.find(t => t.name.includes(name)).query.source.query;
const json = script => JSON.parse(execFileSync(process.execPath, [script], { encoding: "utf8" }));

test("diagnostic insights are bounded HogQL tables that exclude local, audit and QA traffic", () => {
  assert.equal(diagnostics.length, 7);
  const names = [...health, ...diagnostics].map(t => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const t of diagnostics) {
    assert.equal(t.query.source.kind, "HogQLQuery");
    assert.equal(t.dashboards.length, 1);
    assert.match(t.description, /^Last \d+ days\. /);
    const q = t.query.source.query;
    for (const clause of ["properties.release != 'local'", "properties.audit_release IS NULL", outsideQa(QA_WINDOWS)])
      assert.ok(q.includes(clause), t.name + ": " + clause);
    // Every td_ event queried is one the collector accepts.
    for (const [, name] of q.matchAll(/event='td_([a-z_]+)'/g)) assert.ok(Object.hasOwn(eventSchema.actions, name), name);
    // Aggregates only: never messages, URLs, people or raw arguments.
    assert.doesNotMatch(q, /err_msg|\$current_url|\bperson\b|SELECT \*|\$mcp_input_keys|arg_[a-z_]+_type/);
  }
  // The CLI prints the existing tiles, the diagnostics, then time to first value.
  assert.deepEqual(json("scripts/app-health.mjs").map(t => t.name), [...names, ...ttfv.map(t => t.name)]);
});

test("errors are broken down by stage, reason and host app over the last 7 days", () => {
  const q = sql("Errors · Stage");
  assert.match(q, /INTERVAL 7 DAY/);
  assert.match(q, /event='td_error'/);
  assert.match(q, /properties\.action AS stage.*properties\.err_code.*properties\.host_app/s);
  assert.match(q, /GROUP BY 1,2,3/);
});

test("the model funnel follows the client's stages with median and p95 per stage, by engine and host", () => {
  assert.deepEqual(MODEL_FUNNEL, ["start","fetch_done","verify_done","decode_done","session_created","first_infer","ready"]);
  for (const s of MODEL_FUNNEL) assert.ok(MODEL_STAGES.includes(s), s);
  const q = sql("Loading stages");
  for (const s of MODEL_FUNNEL) {
    assert.ok(q.includes(`countIf(properties.action='${s}') AS ${s}_reports`), s);
    assert.ok(q.includes(`quantileIf(0.5)(toFloat(properties.ms), properties.action='${s}')) AS ${s}_p50_ms`), s);
    assert.ok(q.includes(`quantileIf(0.95)(toFloat(properties.ms), properties.action='${s}')) AS ${s}_p95_ms`), s);
  }
  assert.match(q, /properties\.model_id.*properties\.backend.*properties\.host_app/s);
  for (const s of ["cache_hit", "failed", "fallback", "cancelled"]) assert.ok(MODEL_STAGES.includes(s) && q.includes(`'${s}') AS ${s}`), s);
});

test("fallback, handshake and control insights use only known actions and modes", () => {
  const fallback = sql("GPU to CPU");
  assert.match(fallback, /properties\.gpu_vendor.*properties\.platform/s);
  assert.match(fallback, /nullIf\(countIf\(properties\.action='start' AND properties\.backend='webgpu'\),0\)/);
  const panel = sql("handshake");
  for (const [, a] of panel.matchAll(/properties\.action='([a-z_]+)'/g)) assert.ok(PANEL_ACTIONS.includes(a), a);
  for (const [, m] of panel.matchAll(/properties\.mode='([a-z_]+)'/g)) assert.ok(PANEL_MODES.includes(m), m);
  assert.deepEqual([...panel.matchAll(/properties\.mode='([a-z_]+)'/g)].map(m => m[1]).sort(), [...PANEL_MODES].sort());
  assert.match(panel, /quantileIf\(0\.95\)\(toFloat\(properties\.handshake_ms\)/);
  const controls = sql("Controls");
  assert.match(controls, /event='td_control'/);
  assert.match(controls, /ORDER BY app_tool, uses DESC/);
});

test("MCP error insight bands every declared argument and latency reports p95 by tool", () => {
  // Drift check: the declared argument keys in the worker's tool schemas.
  const src = readFileSync("src/worker/index.js", "utf8");
  const declared = new Set();
  for (const m of src.matchAll(/properties:\s*\{([\s\S]*?)\n\s{6}\}/g))
    for (const k of m[1].matchAll(/^\s{8}([a-z_]+):/gm)) declared.add(k[1]);
  if (/properties: textDescription \? \{ text:/.test(src)) declared.add("text");
  // One-line schemas.
  for (const m of src.matchAll(/properties: \{ ([a-z_]+): \{ type:/g)) declared.add(m[1]);
  // No hosted call declares youtube_url since YouTube Transcript left /mcp
  // (src/edition.js hostedMcpOmits), but cached tool lists still send it and get
  // an error, so the error insight keeps its band.
  for (const retired of ["youtube_url"]) declared.add(retired);
  assert.deepEqual([...declared].sort(), [...MCP_ARG_KEYS].sort());
  const errors = sql("Call errors");
  for (const k of MCP_ARG_KEYS) assert.ok(errors.includes(`properties.arg_${k}_band`), k);
  assert.match(errors, /toString\(properties\.\$mcp_is_error\) = 'true'/);
  assert.match(errors, /properties\.err_code/);
  assert.match(sql("Latency and error rate"), /quantile\(0\.95\)\(toFloat\(properties\.\$mcp_duration_ms\)\)\) AS p95_ms/);
});

test("trend tiles only chart events and properties the collector accepts", () => {
  const known = new Set([...Object.keys(eventSchema.options), ...Object.keys(eventSchema.numeric), ...eventSchema.binary,
    "action", "tool", "surface", "release", "client", "browser", "platform", "fallback"]);
  const web = json("scripts/telemetry-dashboard.mjs").insights;
  const tiles = web.filter(t => /^td_(error|model_load|panel|control)$/.test(t.query.series[0].event));
  assert.equal(tiles.length, 8);
  for (const t of tiles) {
    const s = t.query.series[0];
    assert.ok(Object.hasOwn(eventSchema.actions, s.event.slice(3)), s.event);
    assert.ok(known.has(t.query.breakdownFilter.breakdowns[0].property), t.name);
    assert.deepEqual(s.properties[0], { type: "event", key: "release", value: "local", operator: "is_not" });
  }
  const mcp = json("scripts/mcp-dashboard.mjs").insights;
  assert.ok(mcp.some(t => t.query.breakdownFilter.breakdowns[0].property === "err_code"));
  assert.equal(new Set(mcp.map(t => t.name)).size, mcp.length);
  assert.equal(new Set(web.map(t => t.name)).size, web.length);
});

// Synthetic panel run plus diagnostics carrying the same run, tool, surface and client.
function withDiagnostics() {
  const base = example();
  for (const e of base) if (e.properties.surface === "panel") e.properties.client = "openai";
  const run = base[3].properties.run, visit = base[3].distinct_id;
  const diag = (event, action, at, extra = {}) => ({ event, uuid: randomUUID(), distinct_id: visit,
    timestamp: new Date(1700000000000 + at).toISOString(),
    properties: { release: "deadbeef", tool: "voice", surface: "panel", client: "openai", run, action, ...extra } });
  // The model starts loading before the run start arrives, and fails once.
  const extra = [
    diag("td_panel", "handshake_ok", 2400, { host_app: "chatgpt_web", handshake_ms: 120 }),
    diag("td_model_load", "start", 2500, { model_id: "kokoro", backend: "webgpu" }),
    diag("td_model_load", "failed", 3200, { model_id: "kokoro" }),
    diag("td_error", "model_fetch", 3300, { err_code: "fetch_failed" }),
    diag("td_control", "voice.play", 3500),
    diag("td_model_load", "ready", 4500, { model_id: "kokoro", backend: "wasm" }),
  ];
  return { base, mixed: [...base, ...extra], extra };
}

test("run, hand-off and outcome reports ignore diagnostic events that share a run", () => {
  const { base, mixed, extra } = withDiagnostics();
  const a = report(base), b = report(mixed);
  // agent-report drops diagnostic events before counting them as accepted.
  assert.equal(b.coverage.accepted, a.coverage.accepted);
  assert.equal(b.coverage.skipped, a.coverage.skipped + extra.length);
  for (const key of ["handoffs", "runs", "quality", "performance", "voice", "chatgpt_voice", "navigation", "experiments", "clients"])
    assert.deepEqual(b[key], a[key], key);
  assert.deepEqual(b.journeys.searches, a.journeys.searches);
  assert.equal(b.chatgpt_voice.ready, 1);
  assert.equal(b.chatgpt_voice.incomplete, 0);
  assert.equal(handoffs(mixed).events, handoffs(base).events);
  assert.equal(voiceOutcomes(mixed).events, voiceOutcomes(base).events);
  assert.deepEqual(voiceSummary(mixed), voiceSummary(base));
});

test("a run's regression score does not change when diagnostics arrive with it", () => {
  const samples = Array.from({ length: 60 }, () => withDiagnostics());
  const plain = report(samples.flatMap(s => s.base), samples.flatMap(s => s.base));
  const mixed = report(samples.flatMap(s => s.mixed), samples.flatMap(s => s.mixed));
  assert.deepEqual(mixed.regression, plain.regression);
});

test("the weekly export leaves out diagnostic events so they cannot fill the bounded window", () => {
  // The rows selected; the load join reads td_model_load for model labels only, one row per load.
  const q = exportQuery().match(/\nWHERE event IN \([^)]*\)/)[0];
  for (const e of DIAGNOSTIC_EVENTS) assert.doesNotMatch(q, new RegExp("'" + e + "'"));
  for (const e of ["$mcp_tool_call", "td_run_started", "td_run_finished", "td_host", "td_export"]) assert.ok(q.includes("'" + e + "'"), e);
  for (const e of DIAGNOSTIC_EVENTS) assert.ok(Object.hasOwn(eventSchema.actions, e.slice(3)), e);
});

test("Sentry receipts expect every td_error and never a model load, panel or control event", () => {
  assert.equal(sentryExpected("td_error", "model_fetch"), true);
  assert.equal(sentryExpected("td_model_load", "failed"), false);
  assert.equal(sentryExpected("td_panel", "handshake_failed"), false);
  assert.equal(sentryExpected("td_control", "voice.play"), false);
  assert.equal(sentryExpected("td_run_finished", "failed"), true);
  const ev = (event, action) => ({ uuid: randomUUID(), event, timestamp: "2026-12-01T00:00:00.000Z",
    distinct_id: randomUUID(), properties: { action, release: "deadbeef", tool: "voice" } });
  const error = ev("td_error", "model_fetch"), load = ev("td_model_load", "failed");
  const r = reconcileSentry([error, load], [{ event_id: error.uuid.replaceAll("-", ""), release: "deadbeef", environment: "production" }]);
  assert.equal(r.failures, 1);
  assert.equal(r.verified, 1);
  assert.equal(r.ok, true);
});
