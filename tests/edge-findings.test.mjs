import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { validateFinding } from "../scripts/loop/contracts.mjs";
import { countChange, poissonBounds, readPulled } from "../scripts/analytics/edge-findings.mjs";
import { sentryFindings, sentrySeverity, SENTRY_COLUMNS } from "../scripts/analytics/sentry-issues.mjs";
import { mcpEdgeFindings, mcpEdgeQuery, MCP_EDGE_COLUMNS } from "../scripts/analytics/mcp-edge.mjs";

const WINDOW = { since: "24h", baseline_days: 7, from: "2026-12-17T12:00:00Z", to: "2026-12-18T12:00:00Z",
  baseline_from: "2026-12-10T12:00:00Z", baseline_to: "2026-12-17T12:00:00Z" };
const input = rows => ({ rows, window: WINDOW, days: 1, baseline_days: 7 });
const tmp = () => mkdtempSync(join(tmpdir(), "td-edge-"));

// Write an export and its meta record the way telemetry:pull does.
function pulled(dataset, columns, results, meta = {}) {
  const dir = tmp(), file = join(dir, dataset + ".json");
  writeFileSync(file, JSON.stringify({ columns, results }));
  writeFileSync(join(dir, dataset + ".meta.json"), JSON.stringify({ dataset, complete: true, window: WINDOW, ...meta }));
  return file;
}

test("count changes use conservative Poisson bounds", () => {
  const [lo, hi] = poissonBounds(0);
  assert.equal(lo, 0);
  assert.ok(hi > 4 && hi < 6);
  const big = countChange(400, 1, 700, 7);
  assert.equal(big.current, 400);
  assert.equal(big.baseline, 100);
  assert.ok(big.lower > 200 && big.upper < 400);
  // Three events after a quiet week is not yet evidence of a rise.
  assert.ok(countChange(3, 1, 0, 7).lower < 0);
  assert.ok(countChange(10, 1, 0, 7).lower > 0);
});

const issue = (period, id, events, tags = {}) => ({ period, issue_id: id, level: "error", events, ...tags });

test("Sentry issues become new or spiking findings with labels only", () => {
  const voice = { release: "abc1234", tool: "voice", surface: "panel", stage: "load", err_code: "gpu_lost", backend: "webgpu" };
  const r = sentryFindings(input([
    // New: none in the baseline, 30 today, all on one tool.
    issue("current", "101", 30, voice),
    // Spike: 10 a day before, 80 today, split across tools (no tool in the cohort).
    issue("current", "202", 50, { tool: "voice" }), issue("current", "202", 30, { tool: "transcribe" }), issue("baseline", "202", 70),
    // Steady: same rate as before.
    issue("current", "303", 10), issue("baseline", "303", 70),
    // Too few to judge, and a quiet new one that is only reported as new.
    issue("current", "404", 2), issue("current", "505", 4, { tool: "voice", release: "local" }),
    // Rows that are not issues are skipped.
    { period: "current", issue_id: "abc", events: 9 }, { period: "later", issue_id: "1", events: 1 },
  ]));
  r.findings.forEach(validateFinding);
  const byId = Object.fromEntries(r.findings.map(f => [f.id, f]));
  assert.deepEqual(Object.keys(byId).sort(), ["sentry-issue-101", "sentry-issue-202", "sentry-issue-505"]);
  assert.deepEqual(byId["sentry-issue-101"].cohort, voice);
  assert.equal(byId["sentry-issue-101"].metric, "sentry.new_issue_events_per_day");
  assert.equal(byId["sentry-issue-101"].direction, "regressed");
  assert.equal(byId["sentry-issue-101"].severity, "high");
  assert.deepEqual(byId["sentry-issue-101"].repro, { url_path: "/voice" });
  assert.deepEqual(byId["sentry-issue-202"].cohort, {});
  assert.equal(byId["sentry-issue-202"].metric, "sentry.issue_events_per_day");
  assert.deepEqual([byId["sentry-issue-202"].current, byId["sentry-issue-202"].baseline], [80, 10]);
  assert.equal(byId["sentry-issue-202"].direction, "regressed");
  assert.equal(byId["sentry-issue-505"].direction, "new");
  assert.equal(byId["sentry-issue-505"].cohort.release, undefined, "local is not a release");
  assert.equal(r.summary.rows_skipped, 2);
  assert.equal(r.summary.baseline_events, 140);
});

test("Sentry findings with no baseline data at all are new, never regressed", () => {
  const r = sentryFindings(input([issue("current", "101", 30), issue("current", "102", 5)]));
  assert.deepEqual(r.findings.map(f => [f.direction, f.severity, f.baseline]), [["new", "medium", null], ["new", "low", null]]);
});

test("Sentry severity follows the bound and caps warnings at medium", () => {
  assert.equal(sentrySeverity({ lower: 30, isNew: false, level: "error" }), "high");
  assert.equal(sentrySeverity({ lower: 30, isNew: false, level: "warning" }), "medium");
  assert.equal(sentrySeverity({ lower: 6, isNew: true, level: "error" }), "high");
  assert.equal(sentrySeverity({ lower: 6, isNew: false, level: "error" }), "medium");
  assert.equal(sentrySeverity({ lower: 1, isNew: true, level: "error" }), "medium");
  assert.equal(sentrySeverity({ lower: 1, isNew: false, level: "error" }), "low");
});

const mcp = (period, method, tool, outcome, client, requests, ms = requests * 5) => ({ period, edition: "full", method, route: "direct", tool, outcome, client, requests, handler_ms_sum: ms });

test("MCP edge rows become rate, handler time and Worker failure findings", () => {
  const r = mcpEdgeFindings(input([
    // tools/call for transcribe: 2% failures before, 20% now, all from one client.
    mcp("baseline", "tools/call", "transcribe", "ok", "claude", 980), mcp("baseline", "tools/call", "transcribe", "exception", "claude", 20),
    mcp("current", "tools/call", "transcribe", "ok", "claude", 160), mcp("current", "tools/call", "transcribe", "exception", "claude", 40),
    // tools/call for voice: steady.
    mcp("baseline", "tools/call", "voice", "panel_offered", "openai", 700), mcp("current", "tools/call", "voice", "panel_offered", "openai", "100"),
    // initialize got slow: 5 ms to 120 ms on average.
    mcp("baseline", "initialize", "none", "ok", "other", 700, 3500), mcp("current", "initialize", "none", "ok", "other", 100, 12000),
    // tools/list starts rejecting requests that it accepted before.
    mcp("baseline", "tools/list", "none", "ok", "cursor", 700), mcp("current", "tools/list", "none", "ok", "cursor", 60),
    mcp("current", "tools/list", "none", "-32602", "cursor", 40),
    // Worker failures on the home page: 1 a day before, 30 now.
    { period: "baseline", edition: "server", method: "server_error", route: "home", tool: "none", outcome: "http_503", client: "other", requests: 7, handler_ms_sum: 0 },
    { period: "current", edition: "server", method: "server_error", route: "home", tool: "none", outcome: "http_503", client: "other", requests: 30, handler_ms_sum: 0 },
    { period: "current", edition: "full", method: 42 },
  ]));
  r.findings.forEach(validateFinding);
  const has = (metric, cohort) => r.findings.find(f => f.metric === metric && JSON.stringify(f.cohort) === JSON.stringify(cohort));
  const tool = has("mcp.tools_call.error_rate", { tool: "transcribe", surface: "mcp" });
  assert.ok(tool, "transcribe failures");
  assert.deepEqual([tool.direction, tool.severity, tool.current, tool.baseline, tool.n], ["regressed", "high", 0.2, 0.02, 200]);
  assert.deepEqual(tool.repro, { url_path: "/transcribe" });
  assert.deepEqual(has("mcp.tools_call.error_rate", { surface: "mcp", client: "claude" }).repro, { host_app: "claude" });
  assert.ok(!r.findings.some(f => f.cohort.tool === "voice"), "steady tool has no finding");
  const slow = has("mcp.initialize.handler_ms_mean", { surface: "mcp" });
  assert.deepEqual([slow.current, slow.baseline, slow.severity], [120, 5, "medium"]);
  assert.equal(has("mcp.tools_list.rejected_rate", { surface: "mcp", client: "cursor" }).direction, "regressed");
  const home = has("edge.home.server_errors_per_day", { runtime: "worker", err_code: "http_503" });
  assert.deepEqual([home.direction, home.current, home.baseline, home.repro.url_path], ["regressed", 30, 1, "/"]);
  assert.equal(r.summary.rows_skipped, 1);
  assert.equal(r.summary.current_requests, 500);
  // No free text anywhere: every cohort value is a label.
  assert.ok(r.findings.every(f => Object.values(f.cohort).every(v => /^[a-z0-9][a-z0-9_.:-]*$/.test(v))));
});

test("a method the server does not answer gets its own label and finding, not other", () => {
  // A client update starts asking for prompts/list, which the server answers -32601 every time.
  const r = mcpEdgeFindings(input([
    mcp("baseline", "tools/list", "none", "ok", "claude", 700), mcp("current", "tools/list", "none", "ok", "claude", 100),
    mcp("current", "prompts/list", "none", "-32601", "claude", 40),
    mcp("current", "unsupported", "none", "-32601", "openai", 12),
  ]));
  r.findings.forEach(validateFinding);
  const prompts = r.findings.find(f => f.metric === "mcp.prompts_list.rejected_rate" && f.cohort.client === "claude");
  assert.ok(prompts, JSON.stringify(r.findings.map(f => f.metric)));
  assert.deepEqual([prompts.direction, prompts.current, prompts.n], ["new", 1, 40]);
  assert.ok(r.findings.some(f => f.metric === "mcp.unsupported.rejected_rate"));
  assert.ok(!r.findings.some(f => f.metric.startsWith("mcp.other.")));
});

test("a Sentry issue that one browser holds names the browser and its version", () => {
  const safari = { tool: "voice", stage: "decode", err_code: "decode_failed", browser: "safari", major: "18", platform: "mac", os_major: "15",
    err_name: "EncodingError", model_id: "kokoro", app_build: "0123456789ab" };
  const r = sentryFindings(input([
    issue("current", "707", 38, safari), issue("current", "707", 2, { ...safari, browser: "chrome", major: "143" }),
    issue("baseline", "707", 7, safari), issue("baseline", "808", 70),
  ]));
  r.findings.forEach(validateFinding);
  const [f] = r.findings;
  assert.equal(f.direction, "regressed");
  assert.deepEqual(f.cohort, { tool: "voice", stage: "decode", err_code: "decode_failed", browser: "safari", major: "18", platform: "mac",
    os_major: "15", model: "kokoro", err_name: "encodingerror", app_build: "0123456789ab" });
  // Under 90%, a tag names no cohort; a version of 0 never does.
  const mixed = sentryFindings(input([issue("current", "909", 30, { browser: "safari", major: "0" }), issue("current", "909", 10, { browser: "chrome" })]));
  assert.deepEqual(mixed.findings[0].cohort, {});
});

test("the MCP edge query covers each window and leaves out probes and discovery", () => {
  const current = mcpEdgeQuery({ since: "24h" });
  assert.match(current, /timestamp >= now\(\) - INTERVAL '1440' MINUTE\n/);
  assert.doesNotMatch(current, /timestamp </);
  assert.match(current, /blob9 NOT LIKE 'audit-%'/);
  assert.match(current, /blob1 != 'discovery'/);
  assert.match(mcpEdgeQuery({ since: "2h", period: "baseline" }), /INTERVAL '10200' MINUTE\n  AND timestamp < now\(\) - INTERVAL '120' MINUTE/);
  assert.throws(() => mcpEdgeQuery({ since: "1 OR 1=1" }), /--since/);
  assert.throws(() => mcpEdgeQuery({ period: "later" }), /period/);
});

test("readers refuse an incomplete pull and write a findings file from the CLI", () => {
  const asRow = r => SENTRY_COLUMNS.map(c => r[c] ?? null);
  const file = pulled("sentry-issues", SENTRY_COLUMNS, [
    asRow({ period: "current", issue_id: "101", level: "error", tool: "voice", events: 30 }),
    asRow({ period: "baseline", issue_id: "999", level: "error", events: 7 })]);
  assert.equal(readPulled(file).rows[0].tool, "voice");
  const partial = pulled("cf-mcp", MCP_EDGE_COLUMNS, [], { complete: false });
  assert.throws(() => readPulled(partial), /did not complete/);
  const out = join(tmp(), "findings.json");
  const r = spawnSync(process.execPath, ["scripts/analytics/sentry-issues.mjs", file, "--findings-out", out, "--fail-on", "medium"], { encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  const doc = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(doc.window, { from: WINDOW.from, to: WINDOW.to });
  assert.equal(doc.findings[0].id, "sentry-issue-101");
  assert.match(r.stdout, /issues: 1/);
  const bad = spawnSync(process.execPath, ["scripts/analytics/mcp-edge.mjs", partial], { encoding: "utf8" });
  assert.equal(bad.status, 2);
  const q = spawnSync(process.execPath, ["scripts/analytics/mcp-edge.mjs", "--query", "--since", "6h", "--baseline"], { encoding: "utf8" });
  assert.match(q.stdout, /INTERVAL '10440' MINUTE/);
});

test("a missing issue needs a working stream and intact rows before it counts as gone", () => {
  const window = { ...WINDOW, from: WINDOW.baseline_from, baseline_to: WINDOW.baseline_from, baseline_from: "2026-12-03T12:00:00Z" };
  const rows = [issue("baseline", "101", 100)];
  const read = () => sentryFindings({ window, days: 8, baseline_days: 7, rows }).findings.find(f => f.id === "sentry-issue-101");
  assert.equal(read(), undefined);
  rows.push(issue("current", "202", 1));
  assert.equal(read().direction, "gone");
  rows.push(issue("current", "101", null));
  assert.equal(read(), undefined);
  rows.pop();
  rows.push(issue("current", "bad", 1));
  assert.equal(read(), undefined);
});
