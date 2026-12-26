import test from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, HOSTS, LABEL, STAGES, demoRows, funnelQuery, funnelRows, parseArgs, render, summarize } from "../scripts/analytics/funnel.mjs";
import { LIVE_TOOL_IDS, LIVE_TOOL_LABELS, catalogKind, sqlStringList } from "../scripts/analytics/tool-labels.mjs";
import { validLocalEvent, LOCAL_EVENT_LABELS, RETURN_BANDS } from "../src/worker/local-events.js";
import { eventSchema } from "../src/worker/event-schema.js";
import { websiteApps } from "../src/website.js";

const local = { tool: "speak", version: "0.5.2", surface: "stdio", agent: "codex", os: "linux",
  hits: 0, attempts: 0, bytes: 0, download_ms: 0, ok: true, ms: 40 };
const row = (stage, source, host, tool, units, client = "all") => ({ stage, source, host, client, tool, units });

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
  assert.match(sql, /event = 'td_run_started'/);
  assert.match(sql, /\['opened'\]/);
  assert.match(sql, /\['started'\]/);
  assert.match(sql, /'finished'/);
  assert.match(sql, /'live', 'retired'/);
  for (const id of LIVE_TOOL_LABELS) assert.match(sql, new RegExp(`'${id}'`), id);
  assert.doesNotMatch(sql, /'youtube'/);
  assert.doesNotMatch(sql, /'ocr'/);
  assert.throws(() => funnelQuery({ days: 0 }));
  assert.throws(() => funnelQuery({ days: "7; DROP" }));
});

test("live tool labels cover the catalog, website, MCP names and CLI commands", () => {
  assert.ok(LIVE_TOOL_IDS.length >= 11);
  for (const id of Object.keys(websiteApps)) assert.ok(LIVE_TOOL_LABELS.includes(id), id);
  for (const id of LOCAL_EVENT_LABELS.tool) assert.ok(LIVE_TOOL_LABELS.includes(id), id);
  assert.equal(catalogKind("voice"), "live");
  assert.equal(catalogKind("speak"), "live");
  assert.equal(catalogKind("read_aloud"), "live");
  assert.equal(catalogKind("ocr"), "retired");
  assert.equal(catalogKind("youtube"), "retired");
  assert.equal(catalogKind("none"), "other");
  assert.equal(catalogKind("all"), "all");
  assert.equal(sqlStringList(["voice", "speak"]), "('speak', 'voice')");
  assert.throws(() => sqlStringList(["not a label"]));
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
  assert.equal(kept[0].stage, "opened");
  assert.equal(rejected, rows.length - 1);
  const out = JSON.stringify(kept) + render(summarize(kept, { by: "tool" }), { by: "tool", rejected });
  for (const c of canaries) assert.ok(!out.includes(c), c);
  for (const r of kept) for (const k of ["stage", "source", "host", "client", "tool"]) assert.match(r[k], LABEL);
});

test("the reader accepts connector text and refuses a paged response", () => {
  const text = "warning: taxonomy\nstage|source|host|client_key|tool_key|units\nresult|web|web|browser|all|5\n";
  assert.deepEqual(funnelRows(text).rows, [{ stage: "finished", source: "web", host: "web", client: "browser", tool: "all", units: 5 }]);
  assert.throws(() => funnelRows({ columns: COLUMNS, results: [], hasMore: true }), /another page/);
  assert.throws(() => funnelRows("no header here"), /header/);
  // A saved error is not a week without traffic.
  for (const saved of [{ type: "server_error", code: "query_timeout" }, { content: [{ type: "text", text }] }, null])
    assert.throws(() => funnelRows(saved), /No rows in this file/);
});

test("summaries keep sources apart and never add distinct counts", () => {
  const host = summarize(demoRows(), { by: "host" });
  const claudeCard = host.find(r => r.source === "card" && r.host === "claude");
  assert.deepEqual([claudeCard.opened, claudeCard.started, claudeCard.finished, claudeCard.export], [41, 35, 29, 11]);
  assert.equal(claudeCard.started_pct, 85, "open-to-start");
  assert.equal(claudeCard.finished_pct, 83, "start-to-finish, not open-to-finish");
  assert.equal(claudeCard.discovery, null, "cards have no discovery signal");
  const web = host.find(r => r.source === "web");
  assert.equal(web.repeat_7d_pct, 25);
  assert.equal(web.started, 240);
  assert.equal(web.started_pct, 77);
  assert.equal(web.finished_pct, 79);
  const mcp = host.find(r => r.source === "mcp" && r.host === "claude");
  assert.equal(mcp.opened, 64, "the live/all row is used, not voice + transcribe");
  assert.equal(mcp.started, 6);
  assert.equal(mcp.finished_pct, 100);
  assert.equal(mcp.export, null, "MCP has no export signal");
  const mcpChat = host.find(r => r.source === "mcp" && r.host === "chatgpt");
  assert.equal(mcpChat.started, 0);
  assert.equal(mcpChat.export, null);
  for (const r of host) assert.ok(HOSTS.includes(r.host));
  const byTool = summarize(demoRows(), { by: "tool", source: "mcp" });
  assert.ok(byTool.every(r => r.source === "mcp"));
  assert.ok(byTool.some(r => r.tool === "voice" && r.opened === 40 && r.catalog === "live"));
  assert.throws(() => parseArgs(["--by", "name"]));
  assert.throws(() => parseArgs(["--source", "email"]));
});

test("retired tool IDs inflate opened_any and stay out of live conversion", () => {
  const rows = [
    row("discovery", "web", "web", "all", 100),
    row("opened", "web", "web", "all", 91),
    row("opened", "web", "web", "live", 38),
    row("opened", "web", "web", "retired", 53),
    row("opened", "web", "web", "voice", 20),
    row("opened", "web", "web", "transcribe", 18),
    row("opened", "web", "web", "ocr", 30),
    row("opened", "web", "web", "youtube", 23),
    row("started", "web", "web", "all", 30),
    row("started", "web", "web", "live", 30),
    row("started", "web", "web", "voice", 25),
    row("finished", "web", "web", "all", 22),
    row("finished", "web", "web", "live", 22),
    row("finished", "web", "web", "voice", 12),
  ];
  const web = summarize(rows, { by: "host" }).find(r => r.source === "web");
  assert.equal(web.catalog, "live");
  assert.equal(web.opened, 38);
  assert.equal(web.opened_any, 91);
  assert.equal(web.opened_retired, 53);
  assert.equal(web.started, 30);
  assert.equal(web.finished, 22);
  assert.equal(web.started_pct, 79);
  assert.equal(web.finished_pct, 73);
  assert.notEqual(web.opened, web.opened_any);
  const md = render([web], { by: "host" });
  assert.match(md, /opened_any 91 \(38 live, 53 retired\/legacy\)/);
  const byTool = summarize(rows, { by: "tool", source: "web" });
  assert.equal(byTool.find(r => r.tool === "ocr").catalog, "retired");
  assert.equal(byTool.find(r => r.tool === "youtube").catalog, "retired");
  assert.equal(byTool.find(r => r.tool === "voice").catalog, "live");
  assert.equal(byTool.find(r => r.tool === "all").opened, 91);
  assert.equal(byTool.find(r => r.tool === "live").opened, 38);
});

test("a live tool with opens and no starts has a null start-to-finish rate", () => {
  const rows = [
    row("opened", "web", "web", "all", 10),
    row("opened", "web", "web", "live", 10),
    row("opened", "web", "web", "upscale", 10),
    row("finished", "web", "web", "all", 0),
    row("finished", "web", "web", "live", 0),
    row("finished", "web", "web", "upscale", 0),
  ];
  const web = summarize(rows, { by: "host" }).find(r => r.source === "web");
  assert.equal(web.opened, 10);
  assert.equal(web.started, 0);
  assert.equal(web.finished, 0);
  assert.equal(web.started_pct, 0);
  assert.equal(web.finished_pct, null);
  const upscale = summarize(rows, { by: "tool" }).find(r => r.tool === "upscale");
  assert.equal(upscale.opened, 10);
  assert.equal(upscale.started, null);
  assert.equal(upscale.finished_pct, 0, "no started stage: fall back to finished/opened");
});

test("web and card rows stay on their own surfaces", () => {
  const rows = [
    row("opened", "web", "web", "all", 10),
    row("opened", "web", "web", "live", 10),
    row("started", "web", "web", "all", 6),
    row("started", "web", "web", "live", 6),
    row("finished", "web", "web", "all", 4),
    row("finished", "web", "web", "live", 4),
    row("opened", "card", "claude", "all", 7),
    row("opened", "card", "claude", "live", 7),
    row("started", "card", "claude", "all", 5),
    row("started", "card", "claude", "live", 5),
    row("finished", "card", "claude", "all", 3),
    row("finished", "card", "claude", "live", 3),
  ];
  const host = summarize(rows, { by: "host" });
  const web = host.find(r => r.source === "web");
  const card = host.find(r => r.source === "card" && r.host === "claude");
  assert.equal(web.opened, 10);
  assert.equal(card.opened, 7);
  assert.equal(web.started_pct, 60);
  assert.equal(card.started_pct, 71);
  assert.equal(web.finished_pct, 67);
  assert.equal(card.finished_pct, 60);
  assert.equal(host.length, 2, "sources are never added together");
});

test("an older export without live/retired rows still summarizes on all", () => {
  const rows = [
    row("discovery", "web", "web", "all", 50),
    row("opened", "web", "web", "all", 20),
    row("finished", "web", "web", "all", 8),
  ];
  const web = summarize(rows, { by: "host" }).find(r => r.source === "web");
  assert.equal(web.catalog, "all");
  assert.equal(web.opened, 20);
  assert.equal(web.started, null);
  assert.equal(web.finished_pct, 40, "no started stage: open-to-finish");
  assert.equal(web.opened_retired, null);
  assert.ok(STAGES.includes("started"));
});
