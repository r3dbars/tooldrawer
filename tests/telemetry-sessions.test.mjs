import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, sessionsQuery, cfQuery, sessionRows, sessions, formatSessions, columns } from "../scripts/analytics/sessions.mjs";

// Synthetic visits only.
const VISIT_A = "aaaa1111-2222-4333-8444-555566667777";
const VISIT_B = "bbbb1111-2222-4333-8444-555566667777";
const VIEW_A = "cccc1111-2222-4333-8444-555566667777";
const CALL = "dddd1111-2222-4333-8444-555566667777";
const base = Date.parse("2026-12-01T10:00:00.000Z");
const device = { host_app: "claude_ios", platform: "ios", os_major: 18, browser: "safari", major: 18, app_build: "abc1234",
  surface: "panel", release: "deadbee", debug: true, webview: true };
let n = 0;
const ev = (visit, sec, event, props) => ({
  uuid: "u" + ++n, event, timestamp: new Date(base + sec * 1000).toISOString(), distinct_id: visit,
  properties: { view_id: VIEW_A, ...props },
});

function fixture() {
  n = 0;
  return [
    // Same timestamp batch, out of order: seq decides.
    ev(VISIT_A, 2, "td_model_load", { ...device, seq: 3, action: "fetch_done", tool: "voice", model_id: "kokoro", ms: 1830, bytes_mb: 82, cache: false, backend: "wasm" }),
    ev(VISIT_A, 0, "td_panel", { ...device, seq: 1, action: "mount", mode: "full", tool: "voice" }),
    ev(VISIT_A, 2, "td_model_load", { ...device, seq: 2, action: "start", tool: "voice", model_id: "kokoro", backend: "wasm" }),
    ev(VISIT_A, 1, "td_run_started", { ...device, seq: 4, action: "script", tool: "voice", run: "eeee1111-2222-4333-8444-555566667777", call_id: CALL }),
    ev(VISIT_A, 14.3, "td_error", { ...device, seq: 5, action: "model_decode", tool: "voice", model_id: "kokoro", backend: "wasm",
      err_name: "RangeError", err_code: "wasm_memory", err_msg: "Out of memory | allocation <id>" }),
    ev(VISIT_A, 14.3, "td_model_load", { ...device, seq: 6, action: "failed", tool: "voice", model_id: "kokoro", err_code: "wasm_memory" }),
    ev(VISIT_A, 14.4, "td_run_finished", { ...device, seq: 7, action: "failed", tool: "voice", run: "eeee1111-2222-4333-8444-555566667777" }),
    { uuid: "m1", event: "$mcp_tool_call", timestamp: new Date(base - 500).toISOString(), distinct_id: "session-x",
      properties: { call_id: CALL, $mcp_tool_name: "read_aloud", outcome: "panel_offered", $mcp_is_error: false } },
    { uuid: "m2", event: "$mcp_tool_call", timestamp: new Date(base).toISOString(), distinct_id: "session-y",
      properties: { call_id: "unrelated", $mcp_tool_name: "find_tool" } },
    ev(VISIT_B, 30, "td_page_viewed", { seq: 1, action: "home", surface: "web", release: "local", platform: "mac", browser: "chrome", view_id: "ffff1111-2222-4333-8444-555566667777" }),
  ];
}

test("arguments are validated before reaching a query", () => {
  assert.equal(parseArgs(["--query", "--visit", "AAAA1111"]).visit, "aaaa1111");
  assert.equal(parseArgs(["x.json"]).files[0], "x.json");
  for (const bad of [
    ["--query", "--visit", "aaaa'; DROP"], ["--query", "--host", "nope"], ["--query", "--tool", "a b"],
    ["--query", "--since", "2w"], ["--query", "--release", "zz"], ["--query", "--limit", "0"],
    ["--query", "--bogus"], [], ["--query", "x.json"], ["--query", "--release", "local", "--no-local"],
  ]) assert.throws(() => parseArgs(bad), String(bad));
});

test("HogQL picks visits by filter, joins MCP events by call_id and orders by seq", () => {
  const q = sessionsQuery({ debug: true, visit: "aaaa1111", host: "claude_ios", tool: "voice", since: "2h", errors: true, release: "deadbee", noLocal: true });
  assert.match(q, /PostHog project 817129/);
  assert.match(q, /INTERVAL 2 HOUR/);
  assert.match(q, /distinct_id LIKE 'aaaa1111%'/);
  assert.match(q, /countIf\(properties.`debug` = true\) > 0/);
  assert.match(q, /countIf\(properties.`host_app` = 'claude_ios'\) > 0/);
  assert.match(q, /countIf\(properties.`tool` = 'voice'\) > 0/);
  assert.match(q, /countIf\(properties.`release` = 'deadbee'\) > 0/);
  assert.match(q, /countIf\(properties.`release` = 'local'\) = 0/);
  assert.match(q, /event = 'td_error'/);
  assert.match(q, /startsWith\(event, '\$mcp_'\)/);
  assert.match(q, /ORDER BY distinct_id, properties.`view_id`, properties.`seq`/);
  assert.doesNotMatch(q, /\b(INSERT|DELETE|ALTER|DROP)\b/i);
  // Default: nothing excluded, a full visit UUID is matched exactly.
  const plain = sessionsQuery({ visit: VISIT_A, since: "7d" });
  assert.match(plain, /distinct_id = 'aaaa1111-/);
  assert.match(plain, /INTERVAL 7 DAY/);
  assert.doesNotMatch(plain, /'local'/);
  assert.doesNotMatch(plain, /HAVING/);
  // err_msg is the last column so a pipe in it cannot shift other columns.
  assert.equal(columns.at(-1), "err_msg");
});

test("Cloudflare template uses the documented blob layout", () => {
  const q = cfQuery({ tool: "voice", since: "2h", release: "deadbee" });
  assert.match(q, /FROM tooldrawer_mcp/);
  assert.match(q, /blob3 = 'voice'/);
  assert.match(q, /blob9 = 'deadbee'/);
  assert.match(q, /INTERVAL '2' HOUR/);
  assert.match(q, /sum\(_sample_interval\)/);
  assert.match(cfQuery({ noLocal: true }), /blob9 != 'local'/);
});

test("timeline orders by seq, joins MCP calls and summarizes failures", () => {
  const { events } = sessionRows(fixture());
  const { visits, unmatched_mcp } = sessions(events);
  assert.equal(unmatched_mcp, 1);
  const a = visits.find(v => v.visit === VISIT_A);
  assert.equal(a.short, "aaaa1111");
  assert.equal(a.header.host_app, "claude_ios");
  assert.equal(a.header.os_major, 18);
  const names = a.timeline.map(l => l.event + " " + l.action);
  assert.deepEqual(names, [
    "$mcp_tool_call null", "td_panel mount", "td_model_load start", "td_model_load fetch_done", "td_run_started script",
    "td_error model_decode", "td_model_load failed", "td_run_finished failed",
  ]);
  const fetch = a.timeline[3];
  assert.equal(fetch.offset_s, 2.5);
  assert.deepEqual(Object.keys(fetch.fields).slice(0, 2), ["tool", "model_id"]);
  const err = a.timeline[5];
  assert.equal(err.error, true);
  assert.deepEqual(Object.keys(err.fields).slice(0, 3), ["err_name", "err_code", "err_msg"]);
  assert.equal(a.timeline[4].fields.run, "eeee1111");
  assert.equal(a.summary.first_error.err_code, "wasm_memory");
  assert.equal(a.summary.first_error.offset_s, 14.8);
  assert.equal(a.summary.errors, 3);
  assert.equal(a.summary.model_last_stage.kokoro, "failed");
  assert.equal(a.summary.runs_started, 1);
  assert.deepEqual(a.summary.runs_finished, { failed: 1 });
  assert.equal(a.summary.mcp_calls, 1);

  const text = formatSessions({ visits, unmatched_mcp });
  assert.match(text, /== visit aaaa1111/);
  assert.match(text, /host_app=claude_ios  platform=ios\/18  browser=safari\/18  app_build=abc1234  backend=wasm/);
  assert.match(text, /\+2\.5s  td_model_load fetch_done  tool=voice model_id=kokoro ms=1830 bytes_mb=82 cache=false/);
  assert.match(text, /!! td_error model_decode  err_name=RangeError err_code=wasm_memory err_msg="Out of memory \| allocation <id>"/);
  assert.match(text, /summary: first error \+14\.8s td_error model_decode/);
  assert.match(text, /models: kokoro→failed   runs: 1 started, 1 failed/);
});

test("reader filters match the query filters", () => {
  const { events } = sessionRows(fixture());
  assert.deepEqual(sessions(events, { errors: true }).visits.map(v => v.short), ["aaaa1111"]);
  assert.deepEqual(sessions(events, { noLocal: true }).visits.map(v => v.short), ["aaaa1111"]);
  assert.deepEqual(sessions(events, { visit: "bbbb1111" }).visits.map(v => v.short), ["bbbb1111"]);
  assert.deepEqual(sessions(events, { host: "claude_ios", debug: true, tool: "voice" }).visits.map(v => v.short), ["aaaa1111"]);
  assert.equal(sessions(events, { release: "local" }).visits.length, 1);
  assert.equal(sessions(events, { limit: 1 }).visits.length, 1);
});

test("reads flat rows, columns/results and connector pipe tables the same way", () => {
  const flat = fixture().map(({ properties, ...rest }) => ({ ...rest, ...properties }));
  const cols = ["uuid", "timestamp", "distinct_id", "event", ...columns.slice(4)];
  const table = { columns: cols, results: flat.map(r => cols.map(k => r[k] ?? null)) };
  const pipe = [
    "Some taxonomy warning",
    cols.join("|"),
    ...flat.map(r => cols.map(k => r[k] == null ? "(null)" : String(r[k])).join("|")),
  ].join("\n");
  const expected = formatSessions(sessions(sessionRows(fixture()).events));
  for (const input of [flat, table, { results: pipe }, pipe]) {
    const { events, skipped } = sessionRows(input);
    assert.equal(skipped, 0);
    assert.equal(formatSessions(sessions(events)), expected);
  }
  assert.throws(() => sessionRows({ results: [], hasMore: true }));
  assert.throws(() => sessionRows({ columns: ["uuid"], results: [["a", "b"]] }));
});

test("CLI prints a timeline, JSON and queries offline", () => {
  const dir = mkdtempSync(join(tmpdir(), "td-sessions-"));
  try {
    const file = join(dir, "sessions.json");
    writeFileSync(file, JSON.stringify(fixture()));
    const run = (...args) => execFileSync(process.execPath, ["scripts/analytics/sessions.mjs", ...args], { encoding: "utf8" });
    assert.match(run(file), /== visit aaaa1111/);
    const json = JSON.parse(run(file, "--json", "--errors"));
    assert.equal(json.visits.length, 1);
    assert.equal(json.visits[0].summary.first_error.err_name, "RangeError");
    assert.match(run("--query", "--debug"), /^-- ToolDrawer sessions/);
    assert.match(run("--cf"), /tooldrawer_mcp/);
    assert.throws(() => execFileSync(process.execPath, ["scripts/analytics/sessions.mjs", "--query", "--host", "x"], { stdio: "pipe" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
