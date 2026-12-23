// Agent use in the wild (scripts/analytics/agents.mjs) on fictional fixture rows: the call-ID
// join, repeat sessions, unknown clients, test-traffic exclusion and the score records.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  COLUMNS, CALL_LINK_SINCE, agentRows, agentsQuery, agentsCfQuery, agentScores, cfRows, clientLabel, demoRows, main,
  outcomeCategory, parseArgs, render, summarize,
} from "../scripts/analytics/agents.mjs";
import { ADOPTION_SQL } from "../scripts/posthog-scope.mjs";
import { DATASETS } from "../scripts/telemetry-pull.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = r => Object.fromEntries(COLUMNS.map(c => [c, r[c] ?? null]));
const AFTER = "2026-12-18T19:00:00Z"; // after CALL_LINK_SINCE
const BEFORE = "2026-12-17T10:00:00Z"; // before it

const call = (n, { at = AFTER, period = "current", scope = "real", client = "claude-code", evidence = "continued", session = n,
  tool = "read_aloud", route = "direct", outcome = "panel_offered", category = "panel", clientEvidence = "reported" } = {}) =>
  row({ timestamp: at, period, scope, event: "$mcp_tool_call", session: id(1000 + session), session_evidence: evidence,
    client, client_evidence: clientEvidence, mcp_tool: tool, tool, route, outcome, outcome_category: category, call_id: id(n) });
const card = (event, n, { at = AFTER, action, call_id = null, host = "claude_web", scope = "real", period = "current" } = {}) =>
  row({ timestamp: at, period, scope, event, run: id(5000 + n), action, call_id, host_app: host, surface: "panel" });
const local = ({ agent = "claude-code", surface = "stdio", band = null, ok = "true", scope = "real" } = {}) =>
  row({ timestamp: AFTER, period: "current", scope, event: "tooldrawer_local_run", agent, surface, tool: "speak", ok, return_band: band });

function fixture() {
  return [
    // Session 1 (claude-code): two calls, so a repeat session. Call 1 runs, finishes ok and saves.
    call(1, { session: 1 }),
    card("td_run_started", 1, { action: "prefill", call_id: id(1) }),
    card("td_run_finished", 1, { action: "ready" }), // ending joins through the run, without a call ID
    card("td_export", 1, { action: "browser_started" }),
    call(2, { session: 1, tool: "find_tool", route: "search", outcome: "matches", category: "search" }),
    // Session 2 (chatgpt via the "openai" family): panel offered, run cancelled.
    call(3, { session: 2, client: "openai", tool: "open_tool", route: "open" }),
    card("td_run_started", 3, { action: "file", call_id: id(3), host: "chatgpt_web" }),
    card("td_run_finished", 3, { action: "cancelled", host: "chatgpt_web" }),
    // Session 3: a client that sent no name, panel offered but no run arrives (join miss).
    call(4, { session: 3, client: "unknown", clientEvidence: "unknown" }),
    // One-off call: the client did not echo the session header.
    call(5, { session: 4, client: "grok", evidence: "request" }),
    // Offer before the call link shipped: not linkable, so it does not lower the join rate.
    call(6, { session: 5, client: "codex", at: BEFORE }),
    // Previous window: a codex session whose run failed.
    call(7, { session: 6, client: "codex", period: "previous", at: "2026-11-25T10:00:00Z" }),
    card("td_run_started", 7, { action: "file", call_id: id(7), period: "previous", at: "2026-11-25T10:00:10Z", host: "codex" }),
    card("td_run_finished", 7, { action: "failed", period: "previous", at: "2026-11-25T10:00:20Z", host: "codex" }),
    // Test traffic: a QA call with a finished, saved run. Counted only in the traffic table.
    call(8, { session: 7, scope: "test" }),
    card("td_run_started", 8, { action: "prefill", call_id: id(8), scope: "test" }),
    card("td_run_finished", 8, { action: "ready", scope: "test" }),
    // A real card run that names a call the pull never saw.
    card("td_run_started", 9, { action: "prefill", call_id: id(99) }),
    local({ band: "first" }), local({ band: "week" }), local({ agent: "terminal", surface: "cli" }), local({ scope: "test", band: "first" }),
  ];
}

test("clients map onto fixed labels, unknown and unlisted kept apart", () => {
  assert.equal(clientLabel("claude"), "claude-ai");
  assert.equal(clientLabel("openai"), "chatgpt");
  assert.equal(clientLabel("chatgpt"), "chatgpt");
  assert.equal(clientLabel("github-copilot"), "vscode");
  assert.equal(clientLabel("grok"), "grok");
  assert.equal(clientLabel("gemini"), "gemini");
  assert.equal(clientLabel("unlisted"), "unlisted");
  assert.equal(clientLabel("node", "inferred"), "inferred");
  assert.equal(clientLabel("python"), "inferred");
  assert.equal(clientLabel("some-future-label"), "other");
  assert.equal(clientLabel("unknown"), "unknown");
  assert.equal(clientLabel(null), "unknown");
});

test("coverage keeps named, unlisted and inferred clients apart", () => {
  const rows = [
    call(1, { session: 1 }),
    call(2, { session: 2, client: "unlisted" }),
    call(3, { session: 3, client: "curl", clientEvidence: "inferred", evidence: "request" }),
    call(4, { session: 4, client: "unknown", clientEvidence: "unknown", evidence: "request" }),
  ];
  const s = summarize(rows).periods.current;
  assert.deepEqual([s.coverage.client_reported, s.coverage.client_known, s.coverage.client_unlisted, s.coverage.client_inferred],
    [2, 1, 1, 1]);
  assert.deepEqual([s.clients.unlisted.calls, s.clients.inferred.calls, s.clients.unknown.calls], [1, 1, 1]);
  const text = render(summarize(rows));
  assert.match(text, /client sent an unlisted name \| 25% of 4/);
  assert.match(text, /client family inferred \(no name, no session\) \| 25% of 4/);
});

test("every panel run counts by host app and signed MCP family, and hostless runs name their builds", () => {
  const rows = [
    row({ ...card("td_run_started", 1, { host: "grok" }), mcp_family: "cursor", app_build: "c1e3f9178f28" }),
    row({ ...card("td_run_started", 2, { host: null }), mcp_family: "claude", app_build: "0123456789ab" }),
    row({ ...card("td_run_started", 3, { host: null }), app_build: "0123456789ab" }),
    row({ ...card("td_run_started", 4, { host: null }), app_build: "ba9876543210" }),
    row({ ...card("td_run_started", 5, { host: "grok", scope: "test" }), mcp_family: "cursor" }),
  ];
  const cov = summarize(rows).periods.current;
  assert.deepEqual([cov.coverage.panel_runs, cov.coverage.panel_runs_with_host_app, cov.coverage.builds_without_host_app], [4, 1, 2]);
  assert.equal(cov.coverage.rates.host_app_on_runs, 0.25);
  assert.deepEqual(Object.values(cov.run_hosts).map(h => [h.host_app, h.mcp_family, h.runs]).sort(),
    [["grok", "cursor", 1], ["unknown", "claude", 1], ["unknown", "none", 2]]);
  const text = render(summarize(rows));
  assert.match(text, /\| grok \| cursor \| 1 \| 0 \|/);
  assert.match(text, /card builds behind runs without a host app \| 2 \|/);
  assert.doesNotMatch(text, /0123456789ab|c1e3f9178f28/, "builds are counted, never printed");
});

test("the call ID join follows a call to its run ending and save", () => {
  const s = summarize(fixture());
  const cur = s.periods.current.clients;
  assert.deepEqual(
    { linked: cur["claude-code"].linked, ok: cur["claude-code"].ok, saved: cur["claude-code"].saved },
    { linked: 1, ok: 1, saved: 1 });
  assert.deepEqual({ linked: cur.chatgpt.linked, cancelled: cur.chatgpt.cancelled, saved: cur.chatgpt.saved }, { linked: 1, cancelled: 1, saved: 0 });
  assert.equal(cur.unknown.linked, 0);
  // Linkable offers: calls 1, 3, 4 and 5 (call 6 is before the link shipped).
  assert.equal(cur.all.linkable_offers, 4);
  assert.equal(cur.all.panel_offers, 5);
  assert.equal(cur.all.join_rate, 0.5);
  const cov = s.periods.current.coverage;
  assert.equal(cov.rates.join, 0.5);
  assert.equal(cov.orphan_links, 1);
  assert.equal(cov.rates.host_app_on_linked, 1);
  // Card side: three real panel runs since the link, all with a call ID.
  assert.equal(cov.panel_runs_since_link, 3);
  assert.equal(cov.rates.card_runs_with_call_id, 1);
  assert.deepEqual(Object.values(s.periods.current.host_apps).map(h => [h.host_app, h.client, h.linked, h.ok, h.cancelled]).sort(),
    [["chatgpt_web", "chatgpt", 1, 0, 1], ["claude_web", "claude-code", 1, 1, 0]]);
  // The previous window joins on its own.
  assert.deepEqual({ linked: s.periods.previous.clients.codex.linked, failed: s.periods.previous.clients.codex.failed }, { linked: 1, failed: 1 });
});

test("a broken join shows as low coverage, not low completion", () => {
  const rows = [call(1), call(2, { session: 2 }), call(3, { session: 3 })];
  const s = summarize(rows);
  assert.equal(s.periods.current.coverage.rates.join, 0);
  assert.equal(s.periods.current.clients.all.ok_rate, null);
});

test("sessions count once in the window of their first call; repeats need two calls", () => {
  const s = summarize(fixture()).periods.current.clients;
  assert.deepEqual([s["claude-code"].sessions, s["claude-code"].repeat_sessions], [1, 1]);
  assert.deepEqual([s.chatgpt.sessions, s.chatgpt.repeat_sessions], [1, 0]);
  assert.equal(s.grok.sessions, 0, "a one-off call is not a session");
  assert.equal(s.grok.one_off_calls, 1);
  assert.equal(s.all.sessions, 4);
  // A session that started in the previous window stays there.
  const straddle = summarize([
    call(1, { period: "previous", at: "2026-11-20T23:59:00Z" }),
    call(2, { session: 1, at: "2026-11-21T00:01:00Z" }),
  ]).periods;
  assert.deepEqual([straddle.previous.clients.all.sessions, straddle.previous.clients.all.repeat_sessions], [1, 1]);
  assert.equal(straddle.current.clients.all.sessions, 0);
  assert.equal(straddle.current.clients.all.calls, 1);
});

test("tool picked counts find_tool, open_tool and direct calls by client", () => {
  const s = summarize(fixture()).periods.current;
  assert.deepEqual(s.tools["claude-code"], { read_aloud: 1, find_tool: 1 });
  assert.deepEqual(s.clients.all.route, { search: 1, browse: 0, open: 1, direct: 4, rejected: 0 });
});

test("test traffic stays out of every real count and shows in the traffic table", () => {
  const s = summarize(fixture());
  assert.equal(s.periods.current.clients.all.calls, 6);
  assert.deepEqual(s.traffic.tool_calls, { real: 7, test: 1 });
  assert.deepEqual(s.traffic.panel_runs, { real: 4, test: 1 });
  assert.deepEqual(s.traffic.local_runs, { real: 3, test: 1 });
  const local = s.periods.current.local;
  assert.deepEqual(local["claude-code|stdio"], { agent: "claude-code", surface: "stdio", runs: 2, ok: 2, first: 1, returning: 1, no_band: 0 });
  assert.equal(local["terminal|cli"].no_band, 1);
});

test("rows with free text, odd IDs or unknown events are dropped and counted", () => {
  const good = fixture();
  const bad = [
    { ...good[0], client: "Jane's laptop" },
    { ...good[0], call_id: "not-an-id" },
    { ...good[0], event: "td_control" },
    { ...good[0], scope: "maybe" },
  ];
  const { rows, rejected } = agentRows({ columns: COLUMNS, results: [...good, ...bad].map(r => COLUMNS.map(c => r[c])) });
  assert.equal(rows.length, good.length);
  assert.equal(rejected, 4);
  assert.throws(() => agentRows({ columns: COLUMNS, results: [], hasMore: true }), /another page/);
  assert.throws(() => agentRows({ type: "server_error" }), /No rows in this file/);
});

test("older calls without outcome_category fall back to the outcome", () => {
  assert.equal(outcomeCategory({ outcome: "panel_offered" }), "panel");
  assert.equal(outcomeCategory({ outcome: "-32602" }), "invalid_params");
  assert.equal(outcomeCategory({ outcome: "-32601" }), "rpc_error");
  assert.equal(outcomeCategory({ outcome: "matches", outcome_category: "search" }), "search");
});

test("the report prints labels and counts, never an ID", () => {
  const text = render(summarize(fixture(), { cf: cfRows([{ period: "current", scope: "real", client: "claude", requests: 9 }]) }));
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.match(text, /\| claude-code \| 1 \(0\) \| 1 \(0\) \|/);
  assert.match(text, /PostHog real calls \/ Cloudflare real calls \| 6 \/ 9/);
  assert.match(text, /\| tool_calls \| 7 \| 1 \|/);
  assert.match(render(summarize(demoRows())), /## By agent client/);
});

test("score records are valid field scores per client", () => {
  const scores = agentScores(summarize(fixture()), { at: "2026-12-18T20:00:00Z", git: { commit: "abcdef1", dirty: false } });
  scores.forEach(validateScore);
  assert.ok(scores.every(r => r.check === "agents-wild" && r.source === "field"));
  const by = Object.fromEntries(scores.map(r => [r.metric, r]));
  assert.equal(by["claude-code.sessions"].value, 1);
  assert.equal(by["all.join_rate"].value, 0.5);
  assert.equal(by["all.join_rate"].n, 4);
  assert.equal(by["unknown.ok_rate"].value, null);
  assert.equal(by["unknown.ok_rate"].verdict, "skip");
  assert.equal(by["local.claude-code.stdio.returning"].value, 1);
});

test("the query uses the shared test-traffic rule and two adjacent windows", () => {
  const q = agentsQuery({ days: 28 });
  assert.ok(q.includes(ADOPTION_SQL));
  assert.match(q, /INTERVAL 56 DAY/);
  assert.match(q, /INTERVAL 28 DAY, 'current', 'previous'/);
  assert.throws(() => agentsQuery({ days: 0 }), /--days/);
  assert.match(agentsCfQuery({ days: 7 }), /INTERVAL '14' DAY/);
  assert.ok(DATASETS.agents && DATASETS["agents-cf"]);
  assert.equal(DATASETS.agents.sql({}), agentsQuery());
  assert.ok(Date.parse(CALL_LINK_SINCE) > 0);
  assert.equal(parseArgs(["--cf", "x.json"]).cf, "x.json");
});

test("the CLI refuses a failed pull and writes nothing but labels", () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-"));
  try {
    const file = join(dir, "agents.json");
    writeFileSync(file, JSON.stringify({ columns: COLUMNS, results: fixture().map(r => COLUMNS.map(c => r[c])) }));
    writeFileSync(join(dir, "agents.meta.json"), JSON.stringify({ complete: false, reason: "Stale" }));
    assert.throws(() => main([file], { log: () => {} }), /failed pull/);
    writeFileSync(join(dir, "agents.meta.json"), JSON.stringify({ complete: true, fetched_at: "2026-12-18T20:00:00Z", window: { days: 28 } }));
    let out = "";
    main([file, "--json"], { log: s => { out += s; } });
    const json = JSON.parse(out);
    assert.equal(json.periods.current.clients.all.calls, 6);
    assert.doesNotMatch(out, /[0-9a-f]{8}-[0-9a-f]{4}-/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("card runs without a call ID are counted by the card's own reason", () => {
  const rows = [
    card("td_run_started", 20, { action: "script" }),
    { ...card("td_run_started", 21, { action: "script" }), call_link: "edited" },
    { ...card("td_run_started", 22, { action: "script" }), call_link: "edited" },
    { ...card("td_run_started", 23, { action: "script" }), call_link: "no_meta" },
    { ...card("td_run_started", 24, { action: "script", call_id: id(30) }), call_link: "linked" },
    { ...card("td_run_started", 25, { action: "script" }), call_link: "made-up" },
    // Before the call link shipped, and test traffic: neither counts.
    { ...card("td_run_started", 26, { action: "script", at: BEFORE }), call_link: "edited" },
    { ...card("td_run_started", 27, { action: "script", scope: "test" }), call_link: "edited" },
  ];
  const cov = summarize(rows).periods.current.coverage;
  assert.equal(cov.unlinked_runs, 5);
  assert.deepEqual(cov.unlinked_by, { not_sent: 1, edited: 2, no_meta: 1, invalid: 1 });
  const md = render(summarize(rows));
  assert.match(md, /### Card runs without a call ID, by reason/);
  assert.match(md, /\| edited \| 2 \| 0 \|/);
  assert.match(md, /\| all \| 5 \| 0 \|/);
  const scores = agentScores(summarize(rows), { at: "2026-12-19T00:00:00Z" });
  assert.equal(scores.find(s => s.metric === "coverage.unlinked.edited").value, 2);
  scores.forEach(validateScore);
});

test("local package failures group by OS, architecture, Node major and step, counting processes", () => {
  const fail = (process, extra = {}) => ({ ...local({ agent: "terminal", surface: "cli", ok: "false" }), os: "linux", arch: "arm64",
    node_major: "22", stage: "model_session", err_code: "unknown", process, ...extra });
  const rows = [
    fail(id(40)), fail(id(40)), fail(id(40)), fail(id(41)),
    fail(id(42), { arch: "x64", stage: "model_fetch", err_code: "timeout" }),
    // A package from before the labels.
    local({ agent: "terminal", surface: "cli", ok: "false" }),
    local({ ok: "true" }),
  ];
  const f = summarize(rows).periods.current.local_failures;
  const arm = Object.values(f).find(x => x.arch === "arm64");
  assert.deepEqual({ ...arm }, { os: "linux", arch: "arm64", node_major: "22", stage: "model_session", err_code: "unknown",
    runs: 4, processes: 2, unknown_process: 0 });
  const old = Object.values(f).find(x => x.arch === "unknown");
  assert.equal(old.runs, 1);
  assert.equal(old.unknown_process, 1);
  assert.equal(Object.keys(f).length, 3);
  const md = render(summarize(rows));
  assert.match(md, /\| linux \| arm64 \| 22 \| model_session \| unknown \| 4 \| 2 \|/);
  assert.doesNotMatch(md, /00000000-0000-4000/, "no process ID is printed");
});
