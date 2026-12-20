// Agent use in the wild: who calls ToolDrawer over MCP, which tool they pick, and whether the
// panel run it led to finished and saved. One row-level PostHog pull (`telemetry:pull -- agents`),
// read locally. Optional Cloudflare cross-check (`telemetry:pull -- agents-cf`).
//
//   npm run --silent report:agents -- [dist/telemetry/agents.json] [--cf dist/telemetry/agents-cf.json]
//                                     [--json] [--scores]
//   npm run --silent report:agents -- --query [--days 28] [--cf]
//   npm run --silent report:agents -- --demo
//
// The pull holds random IDs (MCP session, call and run) and fixed labels only, in ignored dist/.
// The report prints labels and counts. No ID ever leaves this script. See docs/telemetry.md.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { appendScores, score } from "../loop/contracts.mjs";
import { linkReason } from "./handoffs.mjs";

export const PROJECT_ID = 817129;
export const DEFAULT_DAYS = 28;
export const MAX_ROWS = 50000;
export const DEFAULT_FILE = "dist/telemetry/agents.json";

// First production release whose cards send the server's call ID on basic runs
// (live-20261218-d49f5cc, first call seen at 18:58 UTC). Panel offers before this can never join,
// so the join rate counts offers from here on.
export const CALL_LINK_SINCE = "2026-12-18T18:58:00Z";

export const COLUMNS = ["timestamp", "period", "scope", "event", "session", "session_evidence", "client",
  "client_evidence", "http_client", "mcp_tool", "tool", "route", "outcome", "outcome_category", "call_id", "run",
  "action", "host_app", "agent", "surface", "return_band", "ok", "mcp_family", "app_build",
  // Why a card run has no call ID (call_link), and the local package's cohort labels.
  "call_link", "os", "arch", "node_major", "stage", "err_code", "process"];
export const EVENTS = ["$mcp_tool_call", "td_run_started", "td_run_finished", "td_export", "tooldrawer_local_run"];
export const PERIODS = ["current", "previous"];
export const SCOPES = ["real", "test"];
// Fixed client labels. Order is display order. `unlisted` sent a name the Worker does not list,
// `inferred` sent none and did not echo a session, so only its HTTP client family is known.
export const CLIENTS = ["claude-ai", "claude-code", "claude-desktop", "chatgpt", "codex", "cursor", "vscode", "gemini", "windsurf",
  "zed", "cline", "goose", "lm-studio", "grok", "t3", "inspector", "sdk-default", "other", "unlisted", "inferred", "unknown"];
export const ROUTES = ["search", "browse", "open", "direct", "rejected"];

const LABEL = /^-?[a-z0-9][a-z0-9_-]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_COLUMNS = ["session", "call_id", "run", "process"];
const RUN_OK = new Set(["ready", "step_complete"]);
const RUN_FAILED = new Set(["failed", "timeout", "blocked", "empty"]);
const SAVED = new Set(["browser_started", "host_confirmed"]);
const FOLLOWED = new Set(["continued", "issued"]);
const RETURNING = new Set(["same_day", "week", "month", "later"]);
const SERVER_ERRORS = new Set(["unavailable", "tool_error", "invalid_params", "rpc_error", "exception"]);

const USAGE = `Usage: npm run --silent report:agents -- [dist/telemetry/agents.json] [--cf dist/telemetry/agents-cf.json] [--json] [--scores]
       npm run --silent report:agents -- --query [--days ${DEFAULT_DAYS}] [--cf]
       npm run --silent report:agents -- --demo [--json]
Pull first: npm run telemetry:pull -- agents [--days ${DEFAULT_DAYS}]`;

// ---- Queries ----

function days(n) {
  if (!Number.isInteger(n) || n < 1 || n > 90) throw Error("--days takes 1 to 90");
  return n;
}

const text = expr => `toString(${expr})`;
const label = expr => `if(match(${text(expr)}, '^-?[a-z0-9][a-z0-9_-]{0,39}$'), ${text(expr)}, NULL)`;
const uuid = expr => `if(match(${text(expr)}, '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'), ${text(expr)}, NULL)`;

// Every MCP tool call and every panel run, export and local package run in two adjacent rolling
// windows that end now. Test traffic is kept and marked (scope = 'test') so the report can show
// both counts; the rule is the shared one in scripts/posthog-scope.mjs.
export function agentsQuery({ days: n = DEFAULT_DAYS } = {}) {
  n = days(n);
  return `SELECT timestamp,
  if(timestamp >= now() - INTERVAL ${n} DAY, 'current', 'previous') AS period,
  if(ifNull((${ADOPTION_SQL}), 0), 'real', 'test') AS scope,
  event,
  ${uuid("properties.$mcp_session_id")} AS session,
  ${label("properties.session_evidence")} AS session_evidence,
  ${label("properties.$mcp_client_name")} AS client,
  ${label("properties.client_evidence")} AS client_evidence,
  ${label("properties.$mcp_http_client")} AS http_client,
  ${label("properties.$mcp_tool_name")} AS mcp_tool,
  ${label("properties.tool")} AS tool,
  ${label("properties.route")} AS route,
  ${label("properties.outcome")} AS outcome,
  ${label("properties.outcome_category")} AS outcome_category,
  ${uuid("properties.call_id")} AS call_id,
  ${uuid("properties.run")} AS run,
  ${label("properties.action")} AS action,
  ${label("properties.host_app")} AS host_app,
  ${label("properties.agent")} AS agent,
  ${label("properties.surface")} AS surface,
  ${label("properties.return_band")} AS return_band,
  ${label("properties.ok")} AS ok,
  ${label("properties.mcp_family")} AS mcp_family,
  ${label("properties.app_build")} AS app_build,
  ${label("properties.call_link")} AS call_link,
  ${label("properties.os")} AS os,
  ${label("properties.arch")} AS arch,
  ${label("properties.node_major")} AS node_major,
  ${label("properties.stage")} AS stage,
  ${label("properties.err_code")} AS err_code,
  ${uuid("properties.process")} AS process
FROM events
WHERE timestamp >= now() - INTERVAL ${2 * n} DAY
  AND (event IN ('$mcp_tool_call', 'tooldrawer_local_run')
       OR (event IN ('td_run_started', 'td_run_finished', 'td_export') AND properties.surface = 'panel'))
ORDER BY timestamp
LIMIT ${MAX_ROWS}`;
}

// Cloudflare Analytics Engine: tools/call requests by period, scope and client family, weighted
// for sampling. A cross-check on PostHog delivery, not a second count of people.
export function agentsCfQuery({ days: n = DEFAULT_DAYS } = {}) {
  n = days(n);
  return [
    "-- ToolDrawer tools/call requests by window, scope and client family. Weighted for sampling.",
    `SELECT if(timestamp >= now() - INTERVAL '${n}' DAY, 'current', 'previous') AS period,`,
    "       if(startsWith(blob9, 'audit-') OR blob9 = 'local', 'test', 'real') AS scope,",
    "       blob5 AS client, sum(_sample_interval) AS requests",
    "FROM tooldrawer_mcp",
    `WHERE timestamp >= now() - INTERVAL '${2 * n}' DAY AND index1 != 'server' AND blob1 = 'tools/call'`,
    "GROUP BY period, scope, client",
    "ORDER BY period, scope, requests DESC",
    "LIMIT 1000",
  ].join("\n");
}

// ---- Reading ----

function table(input, columns) {
  let data = typeof input === "string" ? JSON.parse(input) : input;
  if (data && !Array.isArray(data)) {
    if (data.hasMore || data.has_more || data.next) throw Error("The response has another page. Narrow --days.");
    const cols = data.columns || columns;
    data = (data.results || data.rows || data.data || []).map(r => (Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i]])) : r));
  } else if (Array.isArray(data)) {
    data = data.map(r => (Array.isArray(r) ? Object.fromEntries(columns.map((c, i) => [c, r[i]])) : r));
  } else throw Error("Unrecognized response");
  return data;
}

const clean = v => (v === undefined || v === "" ? null : v);

// Keep a row only when its event, window and scope are known, every label is a fixed label and
// every ID is a UUID. Anything else is dropped and counted.
export function agentRows(input) {
  const raw = table(input, COLUMNS);
  if (raw.length >= MAX_ROWS) throw Error(`${raw.length} rows reach the ${MAX_ROWS} limit. Narrow --days.`);
  const rows = [];
  let rejected = 0;
  for (const r of raw) {
    const row = Object.fromEntries(COLUMNS.map(c => [c, clean(r[c])]));
    if (typeof row.ok === "boolean") row.ok = String(row.ok);
    const ok = EVENTS.includes(row.event) && PERIODS.includes(row.period) && SCOPES.includes(row.scope) &&
      typeof row.timestamp === "string" && Number.isFinite(Date.parse(row.timestamp.replace(" ", "T"))) &&
      ID_COLUMNS.every(c => row[c] === null || UUID.test(String(row[c]))) &&
      COLUMNS.every(c => c === "timestamp" || c === "event" || ID_COLUMNS.includes(c) || row[c] === null || LABEL.test(String(row[c])));
    if (ok) rows.push(row);
    else rejected++;
  }
  return { rows, rejected };
}

export function cfRows(input) {
  const raw = table(input, ["period", "scope", "client", "requests"]);
  return raw.filter(r => PERIODS.includes(r.period) && SCOPES.includes(r.scope) && Number.isFinite(Number(r.requests)))
    .map(r => ({ period: r.period, scope: r.scope, client: LABEL.test(String(r.client)) ? r.client : "other", requests: Number(r.requests) }));
}

// ---- Labels ----

// $mcp_client_name is the session's normalized name from initialize ("reported", `unlisted` when
// the Worker does not list it), a user agent hint ("hint"), the HTTP client family ("inferred") or
// "unknown". Map it onto the fixed report labels (src/worker/observability.js MCP_CLIENT_NAMES).
const SAME_LABEL = new Set(["claude-code", "claude-desktop", "codex", "cursor", "gemini", "windsurf", "zed", "cline", "goose",
  "lm-studio", "grok", "t3", "inspector", "sdk-default", "unlisted"]);
const INFERRED = new Set(["node", "python", "curl"]);
export function clientLabel(name, evidence) {
  if (evidence === "inferred" || INFERRED.has(name)) return "inferred";
  switch (name) {
    case "claude": return "claude-ai";
    case "openai": case "chatgpt": return "chatgpt";
    case "vscode": case "github-copilot": return "vscode";
    case null: case undefined: case "unknown": return "unknown";
    default: return SAME_LABEL.has(name) ? name : "other";
  }
}
// Labels that name no client family.
const UNNAMED = new Set(["unknown", "unlisted", "inferred"]);

// Older releases sent only `outcome`; derive the category the same way the Worker does.
export function outcomeCategory(row) {
  if (row.outcome_category) return row.outcome_category;
  const o = row.outcome;
  if (o === "panel_offered") return "panel";
  if (o === "matches" || o === "no_matches") return "search";
  if (o === "ok") return "ok";
  if (o === "soon" || o === "not_found") return "unavailable";
  if (o === "error") return "tool_error";
  if (o === "-32602") return "invalid_params";
  if (o === "exception") return "exception";
  return typeof o === "string" && o.startsWith("-") ? "rpc_error" : "other";
}

const time = s => Date.parse(String(s).replace(" ", "T").replace(/(?<![zZ]|[+-]\d\d:?\d\d)$/, "Z"));
const ratio = (a, b) => (b > 0 ? Math.round((1000 * a) / b) / 1000 : null);

// ---- Summary ----

function blankClient() {
  return { sessions: 0, repeat_sessions: 0, one_off_calls: 0, calls: 0,
    route: Object.fromEntries(ROUTES.map(r => [r, 0])), direct_ok: 0, server_errors: 0,
    panel_offers: 0, linkable_offers: 0, linked: 0, ok: 0, failed: 0, cancelled: 0, no_end: 0, saved: 0 };
}

function blankCoverage() {
  return { calls: 0, client_reported: 0, client_known: 0, client_unlisted: 0, client_inferred: 0, session_followed: 0, call_id: 0,
    linkable_offers: 0, linked: 0, linked_with_host_app: 0, panel_runs_since_link: 0, panel_runs_with_call_id: 0,
    panel_runs: 0, panel_runs_with_host_app: 0, builds_without_host_app: 0, orphan_links: 0,
    // Card runs since the call link without a call ID, by the card's own reason (call_link).
    unlinked_runs: 0, unlinked_by: {} };
}

// Build the join once over every row: call ID -> run(s), run -> ending, run -> saved.
function joins(rows) {
  const runsByCall = new Map(), hostByRun = new Map(), endByRun = new Map(), savedRuns = new Set();
  const rank = { ok: 3, failed: 2, cancelled: 1 };
  for (const r of rows) {
    if ((r.event === "td_run_started" || r.event === "td_run_finished") && r.run) {
      if (r.call_id) {
        if (!runsByCall.has(r.call_id)) runsByCall.set(r.call_id, new Set());
        runsByCall.get(r.call_id).add(r.run);
      }
      if (r.host_app && !hostByRun.has(r.run)) hostByRun.set(r.run, r.host_app);
    }
    if (r.event === "td_run_finished" && r.run) {
      const end = RUN_OK.has(r.action) ? "ok" : RUN_FAILED.has(r.action) ? "failed" : r.action === "cancelled" ? "cancelled" : null;
      if (end && (rank[end] > (rank[endByRun.get(r.run)] ?? 0))) endByRun.set(r.run, end);
    }
    if (r.event === "td_export" && r.run && SAVED.has(r.action)) savedRuns.add(r.run);
  }
  return { runsByCall, hostByRun, endByRun, savedRuns };
}

export function summarize(rows, { cf = null, linkSince = CALL_LINK_SINCE } = {}) {
  const since = time(linkSince);
  const { runsByCall, hostByRun, endByRun, savedRuns } = joins(rows);
  const calls = rows.filter(r => r.event === "$mcp_tool_call");
  const callIds = new Set(calls.map(r => r.call_id).filter(Boolean));

  const out = { periods: {}, traffic: {}, cf: null };
  for (const period of PERIODS) {
    out.periods[period] = { clients: {}, tools: {}, host_apps: {}, run_hosts: {}, local: {}, local_failures: {}, coverage: blankCoverage() };
  }
  const client = (period, c) => (out.periods[period].clients[c] ??= blankClient());

  // Sessions: followed sessions only, assigned to the window of their first call.
  const sessions = new Map();
  for (const r of calls) {
    if (r.scope !== "real" || !r.session || !FOLLOWED.has(r.session_evidence)) continue;
    const s = sessions.get(r.session);
    const t = time(r.timestamp);
    if (!s) sessions.set(r.session, { first: t, period: r.period, client: clientLabel(r.client, r.client_evidence), calls: 1 });
    else {
      s.calls++;
      if (t < s.first) Object.assign(s, { first: t, period: r.period, client: clientLabel(r.client, r.client_evidence) });
    }
  }
  for (const s of sessions.values()) {
    const c = client(s.period, s.client), all = client(s.period, "all");
    for (const x of [c, all]) { x.sessions++; if (s.calls >= 2) x.repeat_sessions++; }
  }

  for (const r of calls) {
    if (r.scope !== "real") continue;
    const p = out.periods[r.period], name = clientLabel(r.client, r.client_evidence), cov = p.coverage;
    const category = outcomeCategory(r);
    const runs = r.call_id ? [...(runsByCall.get(r.call_id) ?? [])] : [];
    const linkable = category === "panel" && time(r.timestamp) >= since;
    let end = null, saved = false, host = null;
    if (runs.length) {
      const ends = runs.map(run => endByRun.get(run));
      end = ends.includes("ok") ? "ok" : ends.includes("failed") ? "failed" : ends.includes("cancelled") ? "cancelled" : "no_end";
      saved = runs.some(run => savedRuns.has(run));
      host = runs.map(run => hostByRun.get(run)).find(Boolean) ?? null;
    }
    for (const c of [client(r.period, name), client(r.period, "all")]) {
      c.calls++;
      if (!r.session || !FOLLOWED.has(r.session_evidence)) c.one_off_calls++;
      if (ROUTES.includes(r.route)) c.route[r.route]++;
      if (category === "ok") c.direct_ok++;
      if (SERVER_ERRORS.has(category)) c.server_errors++;
      if (category === "panel") c.panel_offers++;
      if (linkable) c.linkable_offers++;
      if (runs.length) {
        c.linked++;
        c[end]++;
        if (saved) c.saved++;
      }
    }
    const tool = r.mcp_tool ?? "unknown";
    p.tools[name] ??= {};
    p.tools[name][tool] = (p.tools[name][tool] ?? 0) + 1;
    if (runs.length) {
      const key = (host ?? "unknown") + "|" + name;
      const h = (p.host_apps[key] ??= { host_app: host ?? "unknown", client: name, linked: 0, ok: 0, failed: 0, cancelled: 0, no_end: 0, saved: 0 });
      h.linked++;
      h[end]++;
      if (saved) h.saved++;
    }
    cov.calls++;
    if (r.client_evidence === "reported") cov.client_reported++;
    if (!UNNAMED.has(name)) cov.client_known++;
    if (name === "unlisted") cov.client_unlisted++;
    if (name === "inferred") cov.client_inferred++;
    if (r.session && FOLLOWED.has(r.session_evidence)) cov.session_followed++;
    if (r.call_id) cov.call_id++;
    if (linkable) {
      cov.linkable_offers++;
      if (runs.length) { cov.linked++; if (host) cov.linked_with_host_app++; }
    }
  }

  // Card side: panel runs that carry a call ID, and links to calls the pull never saw. Every run
  // also counts by its own host app and the MCP family signed into its ticket, with no join needed.
  const orphanSeen = new Set(), hostlessBuilds = { current: new Set(), previous: new Set() };
  for (const r of rows) {
    if (r.scope !== "real" || r.event !== "td_run_started") continue;
    const p = out.periods[r.period], cov = p.coverage;
    cov.panel_runs++;
    if (r.host_app) cov.panel_runs_with_host_app++;
    else hostlessBuilds[r.period].add(r.app_build ?? "none");
    const key = (r.host_app ?? "unknown") + "|" + (r.mcp_family ?? "none");
    (p.run_hosts[key] ??= { host_app: r.host_app ?? "unknown", mcp_family: r.mcp_family ?? "none", runs: 0 }).runs++;
    if (time(r.timestamp) >= since) {
      cov.panel_runs_since_link++;
      if (r.call_id) cov.panel_runs_with_call_id++;
      else {
        cov.unlinked_runs++;
        const why = linkReason(r.call_link);
        cov.unlinked_by[why] = (cov.unlinked_by[why] ?? 0) + 1;
      }
    }
    if (r.call_id && !callIds.has(r.call_id) && !orphanSeen.has(r.call_id)) {
      orphanSeen.add(r.call_id);
      cov.orphan_links++;
    }
  }

  // Local package: one install is one cache folder; return_band says first or returning.
  for (const r of rows) {
    if (r.scope !== "real" || r.event !== "tooldrawer_local_run") continue;
    const key = (r.agent ?? "other") + "|" + (r.surface ?? "other");
    const l = (out.periods[r.period].local[key] ??= { agent: r.agent ?? "other", surface: r.surface ?? "other", runs: 0, ok: 0, first: 0, returning: 0, no_band: 0 });
    l.runs++;
    if (r.ok === "true") l.ok++;
    if (r.return_band === "first") l.first++;
    else if (RETURNING.has(r.return_band)) l.returning++;
    else l.no_band++;
    // Failures by cohort: OS, CPU architecture, Node major and the step that
    // failed. Packages before these labels show `unknown`. `processes` counts
    // distinct random process IDs, so one looping process reads as one.
    if (r.ok === "true") continue;
    const cohort = { os: r.os ?? "unknown", arch: r.arch ?? "unknown", node_major: r.node_major ?? "unknown",
      stage: r.stage ?? "unknown", err_code: r.err_code ?? "unknown" };
    const fkey = Object.values(cohort).join("|");
    const f = (out.periods[r.period].local_failures[fkey] ??= { ...cohort, runs: 0, processes: new Set(), unknown_process: 0 });
    f.runs++;
    if (r.process) f.processes.add(r.process);
    else f.unknown_process++;
  }
  for (const period of PERIODS)
    for (const f of Object.values(out.periods[period].local_failures)) f.processes = f.processes.size;

  // Real and test traffic, both windows together.
  const kinds = { "$mcp_tool_call": "tool_calls", td_run_started: "panel_runs", td_export: "panel_exports", tooldrawer_local_run: "local_runs" };
  for (const kind of Object.values(kinds)) out.traffic[kind] = { real: 0, test: 0 };
  for (const r of rows) if (kinds[r.event]) out.traffic[kinds[r.event]][r.scope]++;

  for (const period of PERIODS) {
    const p = out.periods[period];
    p.coverage.builds_without_host_app = hostlessBuilds[period].size;
    for (const c of Object.values(p.clients)) {
      c.join_rate = ratio(c.linked, c.linkable_offers);
      c.ok_rate = ratio(c.ok, c.linked);
      c.save_rate = ratio(c.saved, c.linked);
    }
    const cov = p.coverage;
    cov.rates = {
      client_reported: ratio(cov.client_reported, cov.calls),
      client_known: ratio(cov.client_known, cov.calls),
      client_unlisted: ratio(cov.client_unlisted, cov.calls),
      client_inferred: ratio(cov.client_inferred, cov.calls),
      session_followed: ratio(cov.session_followed, cov.calls),
      call_id: ratio(cov.call_id, cov.calls),
      join: ratio(cov.linked, cov.linkable_offers),
      host_app_on_linked: ratio(cov.linked_with_host_app, cov.linked),
      host_app_on_runs: ratio(cov.panel_runs_with_host_app, cov.panel_runs),
      card_runs_with_call_id: ratio(cov.panel_runs_with_call_id, cov.panel_runs_since_link),
    };
  }

  if (cf) {
    out.cf = {};
    for (const period of PERIODS) {
      const real = cf.filter(r => r.period === period && r.scope === "real").reduce((a, r) => a + r.requests, 0);
      const test = cf.filter(r => r.period === period && r.scope === "test").reduce((a, r) => a + r.requests, 0);
      const posthog = out.periods[period].clients.all?.calls ?? 0;
      out.cf[period] = { real, test, posthog_real: posthog, posthog_share: ratio(posthog, real) };
    }
  }
  return out;
}

// ---- Rendering ----

const cell = v => (v === null || v === undefined ? "-" : String(v));
const pct = v => (v === null || v === undefined ? "-" : Math.round(v * 100) + "%");
const both = (cur, prev) => `${cell(cur)} (${cell(prev)})`;

function mdTable(head, rows) {
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(r => `| ${r.map(cell).join(" | ")} |`)].join("\n");
}

const order = list => (a, b) => (list.indexOf(a) < 0 ? 99 : list.indexOf(a)) - (list.indexOf(b) < 0 ? 99 : list.indexOf(b)) || a.localeCompare(b);

export function render(summary, { meta = null, rejected = 0 } = {}) {
  const cur = summary.periods.current, prev = summary.periods.previous;
  const n = meta?.window?.days ?? DEFAULT_DAYS;
  const out = ["# Agent use in the wild", ""];
  out.push(`Real traffic over the last ${n} days${meta?.fetched_at ? ` to ${meta.fetched_at}` : ""}, with the ${n} days before in brackets. ` +
    "Counts only. Test traffic (local builds, audit marks, debug browsers, QA windows) is left out except in the last table.", "");

  const names = [...new Set([...Object.keys(cur.clients), ...Object.keys(prev.clients)])].filter(c => c !== "all").sort(order(CLIENTS));
  const clientRow = c => {
    const a = cur.clients[c] ?? blankClient(), b = prev.clients[c] ?? blankClient();
    return [c, both(a.sessions, b.sessions), both(a.repeat_sessions, b.repeat_sessions), both(a.one_off_calls, b.one_off_calls),
      both(a.calls, b.calls), both(a.route.search, b.route.search), both(a.route.open, b.route.open), both(a.route.direct, b.route.direct),
      both(a.panel_offers, b.panel_offers), both(a.linked, b.linked), both(a.ok, b.ok), both(a.failed, b.failed),
      both(a.cancelled, b.cancelled), both(a.no_end, b.no_end), both(a.saved, b.saved)];
  };
  out.push("## By agent client", "");
  out.push(mdTable(["client", "sessions", "repeat sessions", "one-off calls", "calls", "find_tool", "open_tool", "direct",
    "panel offers", "linked runs", "ok", "failed", "cancelled", "no end", "saved"], [...names.map(clientRow), clientRow("all")]));
  out.push("", "Sessions are signed MCP sessions (30 minutes) with a first call in the window; repeat sessions made two or more calls. " +
    "One-off calls came from a client that did not echo the session header, so they cannot be followed. Linked runs, ok, failed, cancelled, " +
    "no end and saved follow the call ID into the panel run.", "");

  out.push("## Tools picked, current window", "");
  const toolRows = [];
  for (const c of Object.keys(cur.tools).sort(order(CLIENTS)))
    for (const [t, k] of Object.entries(cur.tools[c]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
      toolRows.push([c, t, k, prev.tools[c]?.[t] ?? 0]);
  out.push(toolRows.length ? mdTable(["client", "MCP tool", "calls", "previous"], toolRows) : "No calls.", "");

  out.push("## Completion by host app, current window", "");
  const hosts = Object.values(cur.host_apps).sort((a, b) => b.linked - a.linked || a.host_app.localeCompare(b.host_app));
  out.push(hosts.length ? mdTable(["host app", "client", "linked runs", "ok", "failed", "cancelled", "no end", "saved"],
    hosts.map(h => [h.host_app, h.client, h.linked, h.ok, h.failed, h.cancelled, h.no_end, h.saved])) : "No linked runs.", "");

  out.push("## Panel runs by host app and MCP caller, current window", "");
  const runHosts = Object.values(cur.run_hosts).sort((a, b) => b.runs - a.runs || a.host_app.localeCompare(b.host_app) || a.mcp_family.localeCompare(b.mcp_family));
  out.push(runHosts.length ? mdTable(["host app", "MCP caller family", "runs", "previous"],
    runHosts.map(h => [h.host_app, h.mcp_family, h.runs, prev.run_hosts[h.host_app + "|" + h.mcp_family]?.runs ?? 0])) : "No panel runs.", "");
  out.push("The host app is the card's own label. The MCP caller family is the client that asked for the card, signed into its " +
    "reporting ticket. They can differ, and a mismatch says the client name does not match the app showing the card.", "");

  out.push("## Local package (CLI and stdio MCP), current window", "");
  const local = Object.values(cur.local).sort((a, b) => b.runs - a.runs || a.agent.localeCompare(b.agent));
  out.push(local.length ? mdTable(["agent", "surface", "runs", "ok", "first install", "returning", "no band"],
    local.map(l => [l.agent, l.surface, both(l.runs, prev.local[l.agent + "|" + l.surface]?.runs ?? 0), l.ok, l.first, l.returning, l.no_band]))
    : "No local runs.", "");
  out.push("Local runs report only when the person sets TOOLDRAWER_DIAGNOSTICS=1. `terminal` is a person at the CLI, not an agent.", "");

  out.push("### Local package failures by platform and step, current window", "");
  const failures = Object.values(cur.local_failures).sort((a, b) => b.runs - a.runs || a.stage.localeCompare(b.stage));
  out.push(failures.length ? mdTable(["os", "arch", "node", "stage", "error code", "failed runs", "processes"],
    failures.map(f => [f.os, f.arch, f.node_major, f.stage, f.err_code, f.runs, f.processes + (f.unknown_process ? ` (+${f.unknown_process} unknown)` : "")]))
    : "No failed local runs.", "");
  out.push("Each package process sends one random process ID, so many failures from one looping process count as one process. " +
    "Packages from before these labels show `unknown`.", "");

  out.push("## Coverage", "");
  const c = cur.coverage, p = prev.coverage;
  const covRow = (name, key, numKey, denKey) => [name, `${pct(c.rates[key])} of ${c[denKey]}`, `${pct(p.rates[key])} of ${p[denKey]}`];
  const covRows = [
    covRow("client reported its name", "client_reported", "client_reported", "calls"),
    covRow("client named (listed name or hint)", "client_known", "client_known", "calls"),
    covRow("client sent an unlisted name", "client_unlisted", "client_unlisted", "calls"),
    covRow("client family inferred (no name, no session)", "client_inferred", "client_inferred", "calls"),
    covRow("session followed", "session_followed", "session_followed", "calls"),
    covRow("call ID on the call", "call_id", "call_id", "calls"),
    covRow("join: linkable panel offers with a run", "join", "linked", "linkable_offers"),
    covRow("host app on linked runs", "host_app_on_linked", "linked_with_host_app", "linked"),
    covRow("host app on panel runs", "host_app_on_runs", "panel_runs_with_host_app", "panel_runs"),
    ["card builds behind runs without a host app", String(c.builds_without_host_app), String(p.builds_without_host_app)],
    covRow("panel runs carrying a call ID", "card_runs_with_call_id", "panel_runs_with_call_id", "panel_runs_since_link"),
    ["runs linked to a call outside the pull", String(c.orphan_links), String(p.orphan_links)],
  ];
  if (summary.cf) {
    const a = summary.cf.current, b = summary.cf.previous;
    covRows.push(["PostHog real calls / Cloudflare real calls", `${a.posthog_real} / ${a.real}`, `${b.posthog_real} / ${b.real}`]);
  }
  out.push(mdTable(["measure", "current", "previous"], covRows));
  out.push("", `Linkable offers are panel offers on or after ${CALL_LINK_SINCE}, when cards began sending the call ID. ` +
    "A card sends the call ID only on the first run after the call, so later runs in the same panel stay unlinked.", "");

  out.push("### Card runs without a call ID, by reason", "");
  const reasons = [...new Set([...Object.keys(c.unlinked_by), ...Object.keys(p.unlinked_by)])]
    .sort((a, b) => (c.unlinked_by[b] ?? 0) - (c.unlinked_by[a] ?? 0) || a.localeCompare(b));
  out.push(reasons.length ? mdTable(["reason", "current", "previous"],
    [...reasons.map(r => [r, c.unlinked_by[r] ?? 0, p.unlinked_by[r] ?? 0]), ["all", c.unlinked_runs, p.unlinked_runs]])
    : "Every card run since the call link carried a call ID.", "");
  out.push("The card names the reason on each run start (`call_link`). `consumed` is a later run after the first; `edited`, " +
    "`other_tool`, `stale`, `busy` and `cancelled` are the person's or host's doing; `no_meta` means the host dropped the result's " +
    "metadata; `no_result` means the run began before any result reached the card; `not_sent` is a card build from before the label.", "");

  out.push("## Real and test traffic, both windows", "");
  out.push(mdTable(["events", "real", "test"], Object.entries(summary.traffic).map(([k, v]) => [k, v.real, v.test])));
  if (summary.cf) out.push("", `Cloudflare tools/call requests: real ${summary.cf.current.real + summary.cf.previous.real}, ` +
    `test ${summary.cf.current.test + summary.cf.previous.test}.`);
  if (rejected) out.push("", `Dropped ${rejected} rows with an unknown event or a value that is not a fixed label or ID.`);
  return out.join("\n");
}

// ---- Score records ----

// Headline numbers for the current window, one record per client and measure, so the loop can
// follow them over time. Values are counts and ratios; labels are fixed.
export function agentScores(summary, { at = new Date().toISOString(), git } = {}) {
  const cur = summary.periods.current;
  const out = [];
  const add = (metric, value, unit, n) => out.push(score({ check: "agents-wild", metric, value, unit, better: "higher",
    n, source: "field", at, ...(git && { git }) }));
  for (const name of Object.keys(cur.clients).sort(order([...CLIENTS, "all"]))) {
    const c = cur.clients[name];
    add(`${name}.sessions`, c.sessions, "count");
    add(`${name}.repeat_sessions`, c.repeat_sessions, "count");
    add(`${name}.calls`, c.calls, "count");
    add(`${name}.panel_offers`, c.panel_offers, "count");
    add(`${name}.linked_runs`, c.linked, "count");
    add(`${name}.ok_runs`, c.ok, "count");
    add(`${name}.saved`, c.saved, "count");
    add(`${name}.join_rate`, c.join_rate, "ratio", c.linkable_offers);
    add(`${name}.ok_rate`, c.ok_rate, "ratio", c.linked);
  }
  const cov = cur.coverage;
  for (const [k, den] of [["client_known", "calls"], ["client_unlisted", "calls"], ["client_inferred", "calls"], ["session_followed", "calls"],
    ["call_id", "calls"], ["join", "linkable_offers"], ["card_runs_with_call_id", "panel_runs_since_link"], ["host_app_on_runs", "panel_runs"]])
    add(`coverage.${k}`, cov.rates[k], "ratio", cov[den]);
  for (const [why, n] of Object.entries(cov.unlinked_by)) add(`coverage.unlinked.${why}`, n, "count");
  for (const l of Object.values(cur.local)) {
    add(`local.${l.agent}.${l.surface}.runs`, l.runs, "count");
    add(`local.${l.agent}.${l.surface}.returning`, l.returning, "count");
  }
  return out;
}

// ---- Synthetic example ----

export function demoRows() {
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const call = (n, at, client, tool, route, outcome, session, evidence = "continued", scope = "real") => ({
    timestamp: at, period: "current", scope, event: "$mcp_tool_call", session: id(1000 + session), session_evidence: evidence,
    client, client_evidence: client === "unknown" ? "unknown" : client === "node" ? "inferred" : "reported", mcp_tool: tool, tool, route, outcome, call_id: id(n) });
  const run = (event, at, n, action, call_id, host_app, mcp_family) => ({ timestamp: at, period: "current", scope: "real", event, run: id(5000 + n),
    action, call_id, host_app, surface: "panel", mcp_family });
  return [
    call(1, "2026-12-18T19:00:00Z", "claude", "read_aloud", "direct", "panel_offered", 1),
    run("td_run_started", "2026-12-18T19:00:20Z", 1, "prefill", id(1), "claude_web", "claude"),
    run("td_run_finished", "2026-12-18T19:00:40Z", 1, "ready", id(1), "claude_web"),
    run("td_export", "2026-12-18T19:00:50Z", 1, "browser_started", null, "claude_web"),
    call(2, "2026-12-18T19:05:00Z", "claude", "transcribe_audio", "direct", "panel_offered", 1),
    call(3, "2026-12-18T19:10:00Z", "claude-code", "find_tool", "search", "matches", 2),
    call(4, "2026-12-18T19:10:30Z", "claude-code", "open_tool", "open", "panel_offered", 2),
    run("td_run_started", "2026-12-18T19:11:00Z", 4, "file", id(4), "other", "claude"),
    run("td_run_finished", "2026-12-18T19:12:00Z", 4, "failed", id(4), "other"),
    call(5, "2026-12-18T19:20:00Z", "openai", "read_aloud", "direct", "panel_offered", 3, "request"),
    run("td_run_started", "2026-12-18T19:20:30Z", 5, "prefill", id(5), "chatgpt_web", "openai"),
    run("td_run_finished", "2026-12-18T19:20:45Z", 5, "cancelled", id(5), "chatgpt_web"),
    call(6, "2026-12-18T19:30:00Z", "unknown", "caption", "direct", "panel_offered", 4, "request"),
    call(8, "2026-12-18T19:32:00Z", "unlisted", "find_tool", "search", "matches", 6),
    call(9, "2026-12-18T19:34:00Z", "node", "find_tool", "search", "matches", 7, "request"),
    call(7, "2026-12-18T19:40:00Z", "codex", "read_aloud", "direct", "panel_offered", 5, "continued", "test"),
    { ...run("td_run_started", "2026-12-18T19:45:00Z", 9, "script", null, "claude_ios", "claude"), call_link: "edited" },
    { ...run("td_run_started", "2026-12-18T19:46:00Z", 10, "script", null, "claude_ios", "claude"), call_link: "consumed" },
    { timestamp: "2026-12-18T19:52:00Z", period: "current", scope: "real", event: "tooldrawer_local_run", agent: "terminal",
      surface: "cli", tool: "transcribe", ok: "false", os: "linux", arch: "arm64", node_major: "22", stage: "model_session",
      err_code: "unknown", process: id(9001) },
    { timestamp: "2026-12-18T19:50:00Z", period: "current", scope: "real", event: "tooldrawer_local_run", agent: "claude-code",
      surface: "stdio", tool: "speak", ok: "true", return_band: "week" },
  ].map(r => Object.fromEntries(COLUMNS.map(c => [c, r[c] ?? null])));
}

// ---- CLI ----

export function parseArgs(argv) {
  const o = { files: [], days: DEFAULT_DAYS };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw Error(a + " needs a value");
      return v;
    };
    if (a === "--query") o.query = true;
    else if (a === "--demo") o.demo = true;
    else if (a === "--json") o.json = true;
    else if (a === "--scores") o.scores = true;
    else if (a === "--days") o.days = days(Number(value()));
    else if (a === "--cf") o.cf = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true;
    else if (a === "--help" || a === "-h") o.help = true;
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else o.files.push(a);
  }
  if (o.files.length > 1) throw Error("Give one agents file");
  return o;
}

function readMeta(file) {
  const meta = file.replace(/\.json$/, "") + ".meta.json";
  if (!existsSync(meta)) return null;
  const m = JSON.parse(readFileSync(meta, "utf8"));
  if (m.complete === false) throw Error(`${file} is from a failed pull: ${m.reason ?? "incomplete"}. Pull again.`);
  return m;
}

export function main(argv = process.argv.slice(2), { log = console.log } = {}) {
  const o = parseArgs(argv);
  if (o.help) return log(USAGE);
  if (o.query) {
    if (o.cf) return log(agentsCfQuery({ days: o.days }));
    log(`-- Run read-only in PostHog project ${PROJECT_ID}, or use: npm run telemetry:pull -- agents`);
    return log(agentsQuery({ days: o.days }));
  }
  let rows, rejected = 0, meta = null, cf = null;
  if (o.demo) rows = demoRows();
  else {
    const file = o.files[0] ?? DEFAULT_FILE;
    if (!existsSync(file)) throw Error(`${file} not found. Run: npm run telemetry:pull -- agents`);
    meta = readMeta(file);
    ({ rows, rejected } = agentRows(readFileSync(file, "utf8")));
    // The Cloudflare cross-check is read from beside the agents file unless named.
    const cfFile = typeof o.cf === "string" ? o.cf : join(dirname(file), "agents-cf.json");
    if (o.cf || existsSync(cfFile)) {
      if (!existsSync(cfFile)) throw Error(`${cfFile} not found. Run: npm run telemetry:pull -- agents-cf`);
      const cfMeta = readMeta(cfFile);
      if (!cfMeta || !meta || cfMeta.window?.days === meta.window?.days) cf = cfRows(readFileSync(cfFile, "utf8"));
    }
  }
  const summary = summarize(rows, { cf });
  if (o.scores && !o.demo) {
    const file = appendScores(agentScores(summary, { at: meta?.fetched_at }));
    if (file && !o.json) log(`Scores appended to ${file}\n`);
  }
  if (o.json) return log(JSON.stringify({ window: meta?.window ?? null, fetched_at: meta?.fetched_at ?? null, rejected, ...summary }, null, 2));
  if (o.demo) log("Synthetic example, not real traffic.\n");
  log(render(summary, { meta, rejected }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(); } catch (err) {
    console.error(err.message);
    console.error(USAGE);
    process.exitCode = 1;
  }
}
