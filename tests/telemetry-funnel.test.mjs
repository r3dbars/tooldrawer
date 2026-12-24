import test from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, HOSTS, LABEL, demoRows, funnelQuery, funnelRows, parseArgs, render, summarize } from "../scripts/analytics/funnel.mjs";
import { validLocalEvent, RETURN_BANDS } from "../src/worker/local-events.js";
import { eventSchema } from "../src/worker/event-schema.js";

const local = { tool: "speak", version: "0.5.2", surface: "stdio", agent: "codex", os: "linux",
  hits: 0, attempts: 0, bytes: 0, download_ms: 0, ok: true, ms: 40 };

test("local runs accept an optional fixed return band and nothing else", () => {
  assert.ok(validLocalEvent(local), "older packages without the band still pass");
  for (const band of RETURN_BANDS) assert.ok(validLocalEvent({ ...local, return_band: band }), band);
  for (const bad of ["Returned after a week", "/home/example/notes.txt", "https://example.com", "", null, 7])
    assert.ok(!validLocalEvent({ ...local, return_band: bad }), String(bad));
  assert.ok(!validLocalEvent({ ...local, return_band: "week", extra: "x" }));
  assert.ok(!validLocalEvent([]));
  // Same vocabulary as the website's opted-in return band.
  assert.deepEqual([...RETURN_BANDS].sort(), [...eventSchema.options.return_band].sort());
});

test("the funnel query reads only fixed-label properties and returns only counts", () => {
  const sql = funnelQuery({ days: 7 });
  const read = new Set([...sql.matchAll(/properties\.(\$?[a-z_]+)/g)].map(m => m[1]));
  const allowed = new Set(["$mcp_client_name", "$mcp_http_client", "$mcp_session_id", "edition", "host_app", "mcp_family",
    "surface", "agent", "tool", "outcome", "outcome_category", "return_band", "action", "ok",
    "release", "audit_release", "debug"]);
  for (const p of read) assert.ok(allowed.has(p), "unexpected property " + p);
  // Never content-bearing fields, raw messages or argument shapes.
  assert.doesNotMatch(sql, /err_msg|\$mcp_error_message|\$mcp_input_keys|arg_|call_id|query|chars|\$ip/);
  // The outer select yields only the six fixed columns; IDs are only counted.
  const outer = sql.slice(0, sql.indexOf("FROM ("));
  assert.match(outer, /count\(DISTINCT unit\) AS units/);
  assert.doesNotMatch(outer.replace("count(DISTINCT unit)", ""), /\bunit\b|distinct_id|uuid/);
  // Unknown strings collapse to 'other' before they leave the database.
  assert.match(sql, /match\(toString\(c\), '\^\[a-z0-9\]/);
  assert.match(sql, /release != 'local'/);
  assert.throws(() => funnelQuery({ days: 0 }));
  assert.throws(() => funnelQuery({ days: "7; DROP" }));
});

test("the reader drops any row carrying free text", () => {
  const canaries = ["My private memo.txt", "https://example.com/a", "Jane Example", "hello world", "a".repeat(41)];
  const rows = [
    ["activation", "card", "claude", "all", "voice", 4],
    ...canaries.map(c => ["activation", "card", "claude", c, "voice", 1]),
    ...canaries.map(c => ["activation", "card", "claude", "all", c, 1]),
    ["activation", "card", "somewhere", "all", "all", 1],
    ["typed text", "card", "claude", "all", "all", 1],
    ["result", "card", "claude", "all", "voice", "3 people"],
  ];
  const { rows: kept, rejected } = funnelRows({ columns: COLUMNS, results: rows });
  assert.equal(kept.length, 1);
  assert.equal(rejected, rows.length - 1);
  const out = JSON.stringify(kept) + render(summarize(kept, { by: "tool" }), { by: "tool", rejected });
  for (const c of canaries) assert.ok(!out.includes(c), c);
  for (const r of kept) for (const k of ["stage", "source", "host", "client", "tool"]) assert.match(r[k], LABEL);
});

test("the reader accepts connector text and refuses a paged response", () => {
  const text = "warning: taxonomy\nstage|source|host|client_key|tool_key|units\nresult|web|web|browser|all|5\n";
  assert.deepEqual(funnelRows(text).rows, [{ stage: "result", source: "web", host: "web", client: "browser", tool: "all", units: 5 }]);
  assert.throws(() => funnelRows({ columns: COLUMNS, results: [], hasMore: true }), /another page/);
  assert.throws(() => funnelRows("no header here"), /header/);
  // A saved error is not a week without traffic.
  for (const saved of [{ type: "server_error", code: "query_timeout" }, { content: [{ type: "text", text }] }, null])
    assert.throws(() => funnelRows(saved), /No rows in this file/);
});

test("summaries keep sources apart and never add distinct counts", () => {
  const host = summarize(demoRows(), { by: "host" });
  const claudeCard = host.find(r => r.source === "card" && r.host === "claude");
  assert.deepEqual([claudeCard.activation, claudeCard.result, claudeCard.export, claudeCard.result_pct], [41, 29, 11, 71]);
  assert.equal(claudeCard.discovery, null, "cards have no discovery signal");
  const web = host.find(r => r.source === "web");
  assert.equal(web.repeat_7d_pct, 25);
  const mcp = host.find(r => r.source === "mcp" && r.host === "claude");
  assert.equal(mcp.activation, 64, "the all row is used, not voice + transcribe");
  for (const r of host) assert.ok(HOSTS.includes(r.host));
  const byTool = summarize(demoRows(), { by: "tool", source: "mcp" });
  assert.ok(byTool.every(r => r.source === "mcp"));
  assert.ok(byTool.some(r => r.tool === "voice" && r.activation === 40));
  assert.throws(() => parseArgs(["--by", "name"]));
  assert.throws(() => parseArgs(["--source", "email"]));
});
