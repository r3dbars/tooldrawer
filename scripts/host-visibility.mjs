// What ToolDrawer can and cannot see inside each chat app: a 12-cell matrix (Claude, ChatGPT,
// Grok, Codex × web, desktop, phone) with four columns per cell. The data lives in
// docs/host-visibility.json and renders to docs/host-visibility.md. See that doc for the rules.
//
//   npm run host:visibility -- --qa-run <id> --host <host> --surface <web|desktop|phone> [--source real|simulated] [--since <UTC>] [--until <UTC>] [--dry-run]
//       [--outcome-reply yes|no]   whether the model named the run outcome on the next turn (never reported by telemetry)
//   npm run host:visibility -- --qa-run <id> --host <host> --related <label> --note "<what ran>"   a client outside the 12 cells
//   npm run host:visibility -- --simulate --host <host>      one raw HTTP MCP session against production, audit-marked
//   npm run host:visibility -- --packet                      the owner packet, with fresh QA run ids
//   npm run host:visibility -- --render | --check            write or check docs/host-visibility.md
//
// Refreshing reads PostHog (Keychain posthog-personal-api-key) and, when a token is available,
// Analytics Engine (Keychain cloudflare-api-token), read-only. It writes counts and fixed labels only.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { HOST_APPS } from "../src/telemetry/vocab.js";
import { clientFamily } from "../src/worker/observability.js";
import { validQaRun, newQaRun, qaRunHeaders, qaRunUrl } from "./loop/qa-run.mjs";

export const DATA = "docs/host-visibility.json";
export const DOC = "docs/host-visibility.md";
export const HOSTS = ["claude", "chatgpt", "grok", "codex"];
export const SURFACES = ["web", "desktop", "phone"];
export const COLUMNS = ["client", "panel", "outcome", "call_join"];
export const STATUSES = ["seen", "not_seen", "partial", "untested"];
export const SOURCES = ["real", "simulated", "none"];
export const PHONE_PLATFORMS = ["ios", "android"];
export const MAX_EVIDENCE = 5;

// The clientFamily() bucket the server gives each host's MCP client name.
export const HOST_FAMILY = { claude: "claude", chatgpt: "openai", grok: "grok", codex: "codex" };
// The $mcp_http_client family a host's user agent should land in, where one exists.
export const HOST_HTTP = { claude: "claude", chatgpt: "openai" };

// host_app labels (src/telemetry/host-app.js) for each cell. Grok and Codex use one label on every
// surface, so their cells split by the panel's platform instead: phone means ios or android.
export const CELL_HOST_APPS = {
  "claude/web": ["claude_web"], "claude/desktop": ["claude_desktop"], "claude/phone": ["claude_ios", "claude_android"],
  "chatgpt/web": ["chatgpt_web"], "chatgpt/desktop": ["chatgpt_desktop"], "chatgpt/phone": ["chatgpt_ios", "chatgpt_android"],
  "grok/web": ["grok"], "grok/desktop": ["grok"], "grok/phone": ["grok"],
  "codex/web": ["codex"], "codex/desktop": ["codex"], "codex/phone": ["codex"],
};
const SPLIT_BY_PLATFORM = new Set(["grok", "codex"]);

export const cellKey = (host, surface) => host + "/" + surface;
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---- Queries (HogQL and Analytics Engine). The run id is validated before it is interpolated. ----

const checkRun = run => { if (!validQaRun(run)) throw Error("Invalid QA run id"); return run; };
const utc = (flag, value) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(value)) throw Error(flag + " takes a UTC time like 2026-12-18T20:00Z");
  const t = value.slice(0, -1).replace("T", " ");
  return "toDateTime('" + (t.length === 16 ? t + ":00" : t) + "')";
};
// Bounds one window. A registered connector URL keeps its run id for every session, so bound both sides.
const checkSince = (since, until) => (since === undefined ? "" : " AND timestamp >= " + utc("--since", since)) +
  (until === undefined ? "" : " AND timestamp < " + utc("--until", until));

export const ROW_COLUMNS = ["event", "action", "host_app", "client", "client_version", "http", "evidence", "family",
  "mode", "platform", "share", "outcome", "has_call", "on", "n"];

// Every event of one run, grouped into fixed labels and counts. No ids leave PostHog.
export function runQuery(run, { since, until, days = 3 } = {}) {
  return "SELECT event, properties.action, properties.host_app, properties.$mcp_client_name, " +
    "properties.$mcp_client_version, properties.$mcp_http_client, properties.client_evidence, properties.mcp_family, " +
    "properties.mode, properties.platform, toString(properties.share), properties.outcome, " +
    "ifNull(properties.call_id, '') != '' AS has_call, toString(properties.on), count() AS n " +
    "FROM events WHERE timestamp > now() - INTERVAL " + days + " DAY" + checkSince(since, until) +
    " AND properties.qa_run = '" + checkRun(run) + "' AND properties.release = 'local' " +
    "GROUP BY event, properties.action, properties.host_app, properties.$mcp_client_name, properties.$mcp_client_version, " +
    "properties.$mcp_http_client, properties.client_evidence, properties.mcp_family, properties.mode, properties.platform, " +
    "toString(properties.share), properties.outcome, has_call, toString(properties.on) LIMIT 5000";
}

export const JOIN_COLUMNS = ["host_app", "platform", "client", "http", "evidence", "client_version", "with_call", "joined"];

// Card runs of this run that carry a call ID, how many match a server $mcp_tool_call.call_id, and the
// normalized client, agent family and initialize version of the session that made each matched call.
export function joinQuery(run, { since, until, days = 3 } = {}) {
  const window = "timestamp > now() - INTERVAL " + (days + 1) + " DAY";
  return "SELECT r.host_app, r.platform, c.client, c.http, c.evidence, i.version, count() AS with_call, countIf(c.hit = 1) AS joined FROM " +
    "(SELECT properties.call_id AS call_id, properties.host_app AS host_app, properties.platform AS platform FROM events " +
    "WHERE timestamp > now() - INTERVAL " + days + " DAY" + checkSince(since, until) + " AND event = 'td_run_started' " +
    "AND properties.qa_run = '" + checkRun(run) + "' AND properties.release = 'local' AND ifNull(properties.call_id, '') != '') AS r " +
    "LEFT JOIN (SELECT properties.call_id AS call_id, 1 AS hit, any(properties.$mcp_client_name) AS client, " +
    "any(properties.$mcp_http_client) AS http, any(properties.client_evidence) AS evidence, any(properties.$mcp_session_id) AS session " +
    "FROM events WHERE " + window + " AND event = '$mcp_tool_call' AND ifNull(properties.call_id, '') != '' GROUP BY call_id) AS c " +
    "ON r.call_id = c.call_id " +
    "LEFT JOIN (SELECT properties.$mcp_session_id AS session, any(properties.$mcp_client_version) AS version FROM events " +
    "WHERE " + window + " AND event = '$mcp_initialize' AND ifNull(properties.$mcp_client_version, '') != '' GROUP BY session) AS i " +
    "ON c.session = i.session " +
    "GROUP BY r.host_app, r.platform, c.client, c.http, c.evidence, i.version";
}

// Analytics Engine rows that name the run (blob11). blob1 method, blob5 client family, blob6 evidence.
export function edgeQuery(run, { days = 3 } = {}) {
  return "SELECT blob1 AS method, blob5 AS client, blob6 AS evidence, SUM(_sample_interval) AS requests " +
    "FROM tooldrawer_mcp WHERE timestamp > NOW() - INTERVAL '" + days + "' DAY AND blob11 = '" + checkRun(run) + "' " +
    "GROUP BY method, client, evidence";
}

// ---- Classifying one run for one cell. Pure: rows in, statuses and counts out. ----

const num = v => Number(v) || 0;
const str = v => (v === null || v === undefined ? "" : String(v));
const yes = v => v === true || v === 1 || v === "true" || v === "1";
const sum = (rows, pred) => rows.reduce((t, r) => t + (pred(r) ? num(r.n) : 0), 0);

export function cellFilter(host, surface) {
  const labels = surface ? CELL_HOST_APPS[cellKey(host, surface)] : Object.entries(CELL_HOST_APPS)
    .filter(([k]) => k.startsWith(host + "/")).flatMap(([, v]) => v);
  if (!labels) throw Error("Unknown cell " + cellKey(host, surface));
  const phone = surface === "phone";
  return r => labels.includes(str(r.host_app)) &&
    (!surface || !SPLIT_BY_PLATFORM.has(host) || PHONE_PLATFORMS.includes(str(r.platform)) === phone);
}

// rows: objects keyed by ROW_COLUMNS; join: objects keyed by JOIN_COLUMNS; edge: {method, client, evidence, requests}.
export function classify({ rows = [], join = [], edge = null } = {}, { host, surface }) {
  if (!HOST_FAMILY[host]) throw Error("Unknown host " + host);
  const family = HOST_FAMILY[host];
  const inCell = cellFilter(host, surface);
  const mcp = rows.filter(r => str(r.event).startsWith("$mcp_") && clientFamily(str(r.client)) === family);
  const panel = rows.filter(r => str(r.event).startsWith("td_") && inCell(r));
  const total = sum(rows, () => true);
  const ev = (r, e, a) => r.event === e && (a === undefined || r.action === a);
  const out = {};

  // Client name and version. Strongest when tied to this panel: the session whose call_id reached a card run.
  const tiedRows = join.filter(r => inCell(r) && num(r.joined) && clientFamily(str(r.client)) === family);
  {
    const init = mcp.filter(r => r.event === "$mcp_initialize" && r.evidence === "reported");
    const c = {
      initialize_reported: sum(init, () => true),
      reported_events: sum(mcp, r => r.evidence === "reported"),
      with_version: sum(init, r => str(r.client_version) !== ""),
      hint_events: sum(mcp, r => r.evidence === "hint"),
      http_match: HOST_HTTP[host] ? sum(mcp, r => r.http === HOST_HTTP[host]) : 0,
      panel_host_app: sum(panel, () => true),
      tied_reported: tiedRows.filter(r => r.evidence === "reported").reduce((t, r) => t + num(r.joined), 0),
      tied_version: tiedRows.filter(r => str(r.client_version) !== "").reduce((t, r) => t + num(r.joined), 0),
      tied_hint: tiedRows.filter(r => r.evidence === "hint").reduce((t, r) => t + num(r.joined), 0),
    };
    const pool = tiedRows.length ? tiedRows : mcp;
    const names = [...new Set(pool.map(r => str(r.client)).filter(n => LABEL.test(n)))].sort();
    const versions = [...new Set((tiedRows.length ? tiedRows : init).map(r => str(r.client_version)).filter(v => /^\d{1,4}(\.\d{1,4})?$/.test(v)))].sort();
    const http = [...new Set(pool.map(r => str(r.http)).filter(n => LABEL.test(n)))].sort();
    const apps = [...new Set(panel.map(r => str(r.host_app)).filter(n => LABEL.test(n)))].sort();
    const missing = [
      !c.panel_host_app && "no panel host_app",
      c.panel_host_app && !c.tied_reported && (c.tied_hint ? "the panel's call came from a session with only a hinted name"
        : "name not tied to this panel by call_id"),
      !c.reported_events && !c.tied_reported && (c.hint_events ? "name only hinted from the agent (no session echo)" : "no reported name"),
      c.reported_events && !c.initialize_reported && !c.tied_reported && "name from the signed session; initialize not in the window",
      (c.tied_reported ? !c.tied_version : c.initialize_reported && !c.with_version) && "no version",
    ].filter(Boolean);
    const status = !total ? "untested" : c.tied_reported && c.tied_version && c.panel_host_app ? "seen"
      : c.reported_events || c.hint_events || c.panel_host_app || c.tied_reported ? "partial" : "not_seen";
    out.client = { status, counts: c, labels: { client: names, version: versions, http, host_app: apps },
      reason: status === "seen" ? "name, version and host_app reported and tied by call_id"
        : status === "partial" ? missing.join("; ") : status === "not_seen" ? "events arrived, none from this host" : "no events" };
  }

  // Panel capabilities.
  {
    const c = {
      mount: sum(panel, r => ev(r, "td_panel", "mount")),
      handshake_ok: sum(panel, r => ev(r, "td_panel", "handshake_ok")),
      handshake_bad: sum(panel, r => ev(r, "td_panel") && ["handshake_failed", "handshake_timeout"].includes(r.action)),
      capability: sum(panel, r => ev(r, "td_capability")),
      ticket_on: sum(panel, r => ev(r, "td_panel", "ticket") && yes(r.on)),
      mode_full: sum(panel, r => ev(r, "td_panel", "mode") && r.mode === "full"),
      mode_restricted: sum(panel, r => ev(r, "td_panel", "mode") && r.mode === "restricted"),
      offered: sum(mcp, r => r.event === "$mcp_tool_call" && r.outcome === "panel_offered"),
    };
    // Opaque origin: Grok's sand-mcp-app: frame always is; a restricted frame blocks Wasm compiles.
    const opaque = host === "grok" && c.mount ? "yes" : c.mode_restricted ? "restricted" : c.mode_full ? "no" : "unknown";
    const status = c.handshake_ok && !c.handshake_bad ? "seen" : c.handshake_ok || c.mount || c.handshake_bad ? "partial"
      : c.offered ? "not_seen" : "untested";
    out.panel = { status, counts: c, labels: { opaque },
      reason: status === "seen" ? "handshake ok" + (c.ticket_on ? ", ticket arrived" : ", no ticket")
        : status === "partial" ? (c.handshake_ok ? "some handshakes failed or timed out" : "mounted, handshake did not complete")
        : status === "not_seen" ? "panel offered, no panel reports" : "no panel offered or reported" };
  }

  // Outcome model context: does the host take the panel's update-model-context and acknowledge results.
  {
    const host_ = r => r.event === "td_host";
    const c = {
      share_true: sum(panel, r => host_(r) && r.action === "connected" && str(r.share) === "true"),
      share_false: sum(panel, r => host_(r) && r.action === "connected" && str(r.share) === "false"),
      connected_basic: sum(panel, r => host_(r) && r.action === "connected" && str(r.share) === ""),
      context_sent: sum(panel, r => host_(r) && r.action === "context_sent"),
      context_failed: sum(panel, r => host_(r) && r.action === "context_failed"),
      result: sum(panel, r => host_(r) && r.action === "result"),
      linked: sum(panel, r => host_(r) && r.action === "linked"),
    };
    const acked = c.context_sent + c.result + c.linked;
    const status = c.share_true && acked ? "seen" : c.share_true || acked ? "partial"
      : c.share_false || c.connected_basic || out.panel.counts.handshake_ok ? "not_seen" : "untested";
    out.outcome = { status, counts: c,
      reason: status === "seen" ? "host offers updateModelContext and acknowledged"
        : status === "partial" ? (c.share_true ? "host offers updateModelContext; no acknowledgment seen" : "result seen without the share flag")
        : status === "not_seen" ? (c.share_false ? "host does not offer updateModelContext"
          : "basic diagnostics only: the share flag and td_host result/linked are detailed-only")
        : "no panel connection reported" };
  }

  // Call-ID join: $mcp_tool_call.call_id reaches td_run_started.call_id.
  {
    const j = join.filter(inCell);  // one row per (host_app, platform, client)
    const c = {
      run_started: sum(panel, r => r.event === "td_run_started"),
      with_call: j.reduce((t, r) => t + num(r.with_call), 0),
      joined: j.reduce((t, r) => t + num(r.joined), 0),
      server_calls_with_id: sum(mcp, r => r.event === "$mcp_tool_call" && yes(r.has_call)),
    };
    const status = c.with_call ? (c.joined === c.with_call ? "seen" : "partial")
      : c.run_started ? "not_seen" : c.server_calls_with_id ? "partial" : "untested";
    out.call_join = { status, counts: c,
      reason: status === "seen" ? `${c.joined} of ${c.with_call} runs joined`
        : status === "partial" ? (c.with_call ? `${c.joined} of ${c.with_call} runs joined` : "server minted call_id; no card run reported")
        : status === "not_seen" ? "card runs arrived without call_id" : "no tool call or run" };
  }

  // Analytics Engine rows for the whole run (not bounded by --since): delivery cross-check, on the client column only.
  if (edge) out.client.counts.edge_run_requests = edge.requests;
  return out;
}

// The run-outcome update is never reported, so a person's check on the next turn is the only evidence.
// "yes" lifts a column with no acknowledgment to partial; it never makes a column seen by itself.
export function withOutcomeReply(result, reply) {
  if (reply === undefined) return result;
  if (!["yes", "no"].includes(reply)) throw Error("--outcome-reply takes yes or no");
  const o = { ...result.outcome, labels: { ...(result.outcome.labels || {}), model_reply: reply } };
  if (reply === "yes" && (o.status === "not_seen" || o.status === "untested")) {
    o.reason = "the model named the run outcome on the next turn; " + (o.status === "untested" ? "no panel telemetry" : o.reason);
    o.status = "partial";
  } else o.reason += reply === "yes" ? "; the model named the run outcome" : "; the model did not name the run outcome";
  return { ...result, outcome: o };
}

export function edgeSummary(rows, host) {
  if (!rows) return null;
  const family = HOST_FAMILY[host];
  return { requests: rows.reduce((t, r) => t + num(r.requests), 0),
    host_requests: rows.filter(r => r.client === family).reduce((t, r) => t + num(r.requests), 0) };
}

// ---- Merging into the matrix. ----

// A column only changes when the run exercised it. Real evidence is never replaced by simulated.
export function mergeColumn(prev, result, { source, date, qa_run }) {
  if (!SOURCES.includes(source) || source === "none") throw Error("source must be real or simulated");
  if (result.status === "untested") return prev;
  if (prev && prev.source === "real" && source === "simulated") return prev;
  const reason = source === "simulated" ? "simulated: " + result.reason : result.reason;
  const status = source === "simulated" && result.status === "seen" ? "partial" : result.status;
  const entry = { date, qa_run, source, status: result.status, counts: result.counts, ...(result.labels && { labels: result.labels }) };
  return { status, source, reason, evidence: [entry, ...(prev?.evidence || [])].slice(0, MAX_EVIDENCE) };
}

const SERVER_COLUMNS = ["client"];

export function applyRun(matrix, { host, surface, related, note, source, date, qa_run, result }) {
  const next = structuredClone(matrix);
  if (related) {
    if (!LABEL.test(related)) throw Error("--related takes a short fixed label");
    const prev = next.related.find(r => r.label === related);
    const row = prev || { label: related, host, note: note || "", columns: {} };
    if (note) row.note = note;
    for (const col of COLUMNS) row.columns[col] = mergeColumn(row.columns[col], result[col], { source, date, qa_run }) ||
      { status: "untested", source: "none", reason: "not run", evidence: [] };
    if (!prev) next.related.push(row);
  } else {
    const cell = next.cells[cellKey(host, surface)];
    if (!cell) throw Error("Unknown cell " + cellKey(host, surface));
    // A simulated session only shows what the server records for a client name, so it fills the client column only.
    for (const col of source === "simulated" ? SERVER_COLUMNS : COLUMNS)
      cell.columns[col] = mergeColumn(cell.columns[col], result[col], { source, date, qa_run }) || cell.columns[col];
  }
  next.updated = date;
  return next;
}

// ---- Validation (also run by tests/host-visibility.test.mjs). ----

export function validate(m) {
  const errors = [];
  const e = msg => errors.push(msg);
  const checkColumn = (where, col) => {
    if (!col) return e(where + ": missing");
    if (!STATUSES.includes(col.status)) e(where + ": bad status " + col.status);
    if (!SOURCES.includes(col.source)) e(where + ": bad source " + col.source);
    if (typeof col.reason !== "string" || !col.reason) e(where + ": no reason");
    if (!Array.isArray(col.evidence)) return e(where + ": evidence is not a list");
    if (col.status === "untested" && col.source !== "none") e(where + ": untested with a source");
    if (col.status !== "untested") {
      if (!col.evidence.length) e(where + ": " + col.status + " without evidence");
      if (col.source === "none") e(where + ": " + col.status + " without a source");
    }
    for (const ev of col.evidence) {
      if (!DATE.test(ev.date || "")) e(where + ": evidence without a date");
      if (!validQaRun(ev.qa_run)) e(where + ": evidence without a valid qa_run");
      if (!SOURCES.includes(ev.source) || ev.source === "none") e(where + ": evidence without a source");
      for (const [k, v] of Object.entries(ev.counts || {}))
        if (!LABEL.test(k) || !Number.isInteger(v) || v < 0) e(where + ": count " + k + " is not a non-negative integer");
      for (const v of Object.values(ev.labels || {}).flat()) if (!/^[a-z0-9][a-z0-9_.-]{0,39}$/.test(v)) e(where + ": label is not fixed");
    }
  };
  for (const h of HOSTS) for (const s of SURFACES) {
    const key = cellKey(h, s), cell = m.cells?.[key];
    if (!cell) { e(key + ": missing cell"); continue; }
    if (cell.host !== h || cell.surface !== s) e(key + ": host or surface mismatch");
    for (const app of cell.host_app || []) if (!HOST_APPS.includes(app)) e(key + ": unknown host_app " + app);
    if (JSON.stringify(cell.host_app) !== JSON.stringify(CELL_HOST_APPS[key])) e(key + ": host_app differs from CELL_HOST_APPS");
    for (const c of COLUMNS) checkColumn(key + "." + c, cell.columns?.[c]);
    if (Object.keys(cell.columns || {}).length !== COLUMNS.length) e(key + ": extra columns");
  }
  if (Object.keys(m.cells || {}).length !== HOSTS.length * SURFACES.length) e("cells: expected 12");
  for (const r of m.related || []) {
    if (!LABEL.test(r.label || "")) e("related: bad label");
    if (!HOSTS.includes(r.host)) e("related " + r.label + ": bad host");
    for (const c of COLUMNS) checkColumn("related " + r.label + "." + c, r.columns?.[c]);
  }
  return errors;
}

export function emptyMatrix() {
  const cells = {};
  for (const host of HOSTS) for (const surface of SURFACES) {
    const columns = {};
    for (const c of COLUMNS) columns[c] = { status: "untested", source: "none", reason: "not run", evidence: [] };
    cells[cellKey(host, surface)] = { host, surface, host_app: CELL_HOST_APPS[cellKey(host, surface)], columns };
  }
  return { version: 1, updated: "", cells, related: [] };
}

export function summary(m) {
  const t = { real: 0, simulated: 0, untested: 0 };
  for (const cell of Object.values(m.cells)) for (const c of COLUMNS) {
    const col = cell.columns[c];
    if (col.status === "untested") t.untested++; else t[col.source]++;
  }
  return t;
}

// ---- Rendering. ----

const MARK = { seen: "seen", not_seen: "not seen", partial: "partial", untested: "untested" };
const fmt = col => col.status === "untested" ? "untested"
  : `**${MARK[col.status]}**${col.source === "simulated" ? " (simulated)" : ""}: ${col.reason.replace(/^simulated: /, "")}`;
const runs = col => [...new Set(col.evidence.map(ev => "`" + ev.qa_run + "` " + ev.date))].join(", ");

export function render(m) {
  const t = summary(m);
  const lines = [
    "<!-- Generated by `npm run host:visibility -- --render` from host-visibility.json. Edit the JSON, not this table. -->",
    "",
    "| Host | Surface | Client name and version | Panel | Outcome model context | Call-ID join |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const h of HOSTS) for (const s of SURFACES) {
    const cell = m.cells[cellKey(h, s)];
    lines.push(`| ${h} | ${s} | ` + COLUMNS.map(c => fmt(cell.columns[c])).join(" | ") + " |");
  }
  lines.push("", `Column cells: ${t.real} from real audit runs, ${t.simulated} simulated, ${t.untested} untested (of ${HOSTS.length * SURFACES.length * COLUMNS.length}). Updated ${m.updated || "never"}.`, "");
  lines.push("### Evidence", "", "| Cell | Column | Runs | Counts |", "| --- | --- | --- | --- |");
  const counts = col => col.evidence[0] ? Object.entries(col.evidence[0].counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(", ") || "all zero" : "";
  const labels = col => {
    const l = col.evidence[0]?.labels;
    return l ? Object.entries(l).filter(([, v]) => v.length || typeof v === "string").map(([k, v]) => `${k}: ${[].concat(v).join("/")}`).join("; ") : "";
  };
  for (const h of HOSTS) for (const s of SURFACES) for (const c of COLUMNS) {
    const col = m.cells[cellKey(h, s)].columns[c];
    if (!col.evidence.length) continue;
    lines.push(`| ${h}/${s} | ${c} | ${runs(col)} | ${[counts(col), labels(col)].filter(Boolean).join("; ")} |`);
  }
  if (m.related.length) {
    lines.push("", "### Related clients outside the 12 cells", "", "| Client | What ran | Client name | Panel | Outcome | Call-ID join | Runs |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const r of m.related)
      lines.push(`| ${r.label} | ${r.note} | ` + COLUMNS.map(c => fmt(r.columns[c])).join(" | ") + ` | ${runs(r.columns.client)} |`);
    lines.push("", "| Client | Column | Counts |", "| --- | --- | --- |");
    for (const r of m.related) for (const c of COLUMNS) {
      const col = r.columns[c];
      if (col.evidence.length) lines.push(`| ${r.label} | ${c} | ${[counts(col), labels(col)].filter(Boolean).join("; ")} |`);
    }
  }
  return lines.join("\n") + "\n";
}

const START = "<!-- matrix:start -->", END = "<!-- matrix:end -->";
export function spliceDoc(doc, table) {
  const a = doc.indexOf(START), b = doc.indexOf(END);
  if (a < 0 || b < a) throw Error(DOC + " has no matrix markers");
  return doc.slice(0, a + START.length) + "\n" + table + doc.slice(b);
}

// ---- Simulated MCP sessions: what the server records for a client name and agent. ----
// These names are assumptions for the simulation, never evidence of what the real client sends.
export const SIM_CLIENTS = {
  claude: { name: "claude-ai", version: "0.1.0", ua: "Claude-User" },
  chatgpt: { name: "openai-mcp", version: "1.0.0", ua: "openai-mcp/1.0.0" },
  grok: { name: "grok", version: "1.0.0", ua: "node" },
  codex: { name: "codex-mcp-client", version: "0.178.0", ua: "codex_cli_rs/0.178.0" },
};

async function rpc(url, body, headers, fetchImpl) {
  const res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json",
    Accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(body) });
  const text = await res.text();
  let data = null;
  const line = text.split("\n").find(l => l.startsWith("data:"));
  try { data = JSON.parse(line ? line.slice(5) : text); } catch {}
  return { status: res.status, session: res.headers.get("mcp-session-id"), data };
}

export async function simulate(host, { base = "https://tooldrawer.app/mcp", run = newQaRun("sim" + host), fetch: f = globalThis.fetch } = {}) {
  const sim = SIM_CLIENTS[host];
  if (!sim) throw Error("Unknown host " + host);
  const headers = { ...qaRunHeaders(run), "User-Agent": sim.ua };
  const steps = [];
  const init = await rpc(base, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18",
    capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } },
    clientInfo: { name: sim.name, version: sim.version } } }, headers, f);
  steps.push(["initialize", init.status, !!init.session]);
  if (init.session) headers["Mcp-Session-Id"] = init.session;
  await rpc(base, { jsonrpc: "2.0", method: "notifications/initialized" }, headers, f);
  const list = await rpc(base, { jsonrpc: "2.0", id: 2, method: "tools/list" }, headers, f);
  steps.push(["tools/list", list.status, (list.data?.result?.tools || []).length]);
  const call = await rpc(base, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "open_tool", arguments: { tool_id: "voice" } } }, headers, f);
  steps.push(["tools/call", call.status, !!call.data?.result?._meta?.["tooldrawer/call"]]);
  return { run, steps };
}

// ---- Owner packet. ----

export const PACKET = [
  { host: "claude", surfaces: ["web", "desktop", "phone"], where: "claude.ai → Settings → Connectors → Add custom connector, named \"ToolDrawer visibility\". It syncs to the desktop and phone apps. Keep the existing QA connector; its run id is shared with other agents' sessions.",
    taps: { web: "claude.ai in a desktop browser", desktop: "the Claude desktop app", phone: "the Claude iPhone app" } },
  { host: "chatgpt", surfaces: ["web", "desktop", "phone"], where: "chatgpt.com → Settings → Apps & Connectors → Advanced → Developer mode on → Create, name it \"ToolDrawer visibility\", no auth.",
    taps: { web: "chatgpt.com in a desktop browser", desktop: "the ChatGPT desktop app", phone: "the ChatGPT iPhone app" } },
  { host: "grok", surfaces: ["web", "desktop", "phone"], where: "add it as a custom MCP connector in Grok, the way the site's Grok setup card shows, with the URL below instead of the normal one.",
    taps: { web: "grok.com in a desktop browser", desktop: "the Grok desktop app, if installed", phone: "the Grok iPhone app" } },
  { host: "codex", surfaces: ["desktop", "web", "phone"], where: "in the Codex desktop app's MCP server settings, add a streamable HTTP server with the URL below. Remove it afterwards.",
    taps: { desktop: "the Codex desktop app", web: "Codex on the web, only if its environment settings offer MCP servers", phone: "the Codex tab of the ChatGPT iPhone app, only if it offers MCP servers" } },
];

export function packet({ run = () => newQaRun(), now = new Date() } = {}) {
  const t = now.toISOString().slice(0, 16);
  const lines = ["# Host visibility: owner packet", "",
    "One connector per host, about five minutes each. Per surface: note the UTC time, open a new chat and do steps 2 to 4.", "",
    "2. Type: `Use ToolDrawer to read this aloud: The quick test line.`",
    "3. In the card, open **Device & privacy** and turn on detailed reports. Tap **Play**, wait for audio, then tap **Send to chat**.",
    "4. Type: `Did the read-aloud run finish?` and note whether the reply mentions the run (the run outcome reached the model).", ""];
  for (const p of PACKET) {
    const id = run();
    lines.push(`## ${p.host} (QA run \`${id}\`)`, "", `1. Once: ${p.where}`, `   URL: \`${qaRunUrl("https://tooldrawer.app/mcp", id)}\``, "");
    for (const s of p.surfaces)
      lines.push(`* **${s}**, ${p.taps[s]}. Then: \`npm run host:visibility -- --qa-run ${id} --host ${p.host} --surface ${s} --since <start, e.g. ${t}Z> --until <end> --outcome-reply <yes|no>\``);
    lines.push("");
  }
  return lines.join("\n");
}

// ---- Reading production. ----

async function readProduction(run, host, { since, until }) {
  const { client, HOST, PROJECT } = await import("./posthog-publish.mjs");
  const { posthogKey, hogql, readKeychain } = await import("./telemetry-pull.mjs");
  const api = client(posthogKey(), { host: process.env.POSTHOG_HOST || HOST, project: process.env.POSTHOG_PROJECT_ID || PROJECT });
  const toObjects = (res, cols) => res.results.map(row => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
  const rows = toObjects(await hogql(api, runQuery(run, { since, until })), ROW_COLUMNS);
  const join = toObjects(await hogql(api, joinQuery(run, { since, until })), JOIN_COLUMNS);
  let edge = null, edgeNote = "skipped: no Cloudflare token";
  const token = process.env.CLOUDFLARE_API_TOKEN || readKeychain("cloudflare-api-token");
  if (token) {
    const auth = { Authorization: "Bearer " + token };
    let account = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!account) {
      const list = await (await fetch("https://api.cloudflare.com/client/v4/accounts", { headers: auth })).json();
      if (list?.result?.length === 1) account = list.result[0].id;
    }
    if (account && /^[a-f0-9]{32}$/.test(account)) {
      const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`,
        { method: "POST", headers: { ...auth, "Content-Type": "text/plain" }, body: edgeQuery(run) });
      if (res.ok) { edge = edgeSummary((await res.json()).data, host); edgeNote = "ok"; } else edgeNote = "Analytics Engine " + res.status;
    } else edgeNote = "skipped: no single Cloudflare account";
  }
  return { rows, join, edge, edgeNote };
}

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const flag = { "--qa-run": "run", "--host": "host", "--surface": "surface", "--source": "source", "--since": "since", "--until": "until",
      "--related": "related", "--note": "note", "--outcome-reply": "outcome_reply" }[a];
    if (flag) { if (argv[i + 1] === undefined) throw Error(a + " needs a value"); o[flag] = argv[++i]; }
    else if (["--dry-run", "--render", "--check", "--simulate", "--packet", "--json"].includes(a)) o[a.slice(2).replace("-", "_")] = true;
    else throw Error("Unknown argument " + a);
  }
  return o;
}

export async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  const load = () => JSON.parse(readFileSync(DATA, "utf8"));
  if (o.render || o.check) {
    const doc = readFileSync(DOC, "utf8"), want = spliceDoc(doc, render(load()));
    if (o.check) { if (doc !== want) { console.error(DOC + " is out of date. Run npm run host:visibility -- --render"); return 1; } console.log(DOC + " is up to date"); return 0; }
    writeFileSync(DOC, want); console.log("Wrote " + DOC); return 0;
  }
  if (o.packet) { console.log(packet()); return 0; }
  if (!HOSTS.includes(o.host)) throw Error("--host takes " + HOSTS.join(", "));
  if (o.simulate) { const r = await simulate(o.host); console.log(JSON.stringify(r)); return 0; }
  checkRun(o.run);
  if (!o.related && !SURFACES.includes(o.surface)) throw Error("--surface takes " + SURFACES.join(", "));
  const source = o.source || "real";
  const { rows, join, edge, edgeNote } = await readProduction(o.run, o.host, o);
  const result = withOutcomeReply(classify({ rows, join, edge }, { host: o.host, surface: o.related ? undefined : o.surface }), o.outcome_reply);
  const date = new Date().toISOString().slice(0, 10);
  const next = applyRun(load(), { host: o.host, surface: o.surface, related: o.related, note: o.note, source, date, qa_run: o.run, result });
  const errors = validate(next);
  if (errors.length) throw Error("The refreshed matrix is invalid: " + errors.join("; "));
  const report = { qa_run: o.run, events: rows.reduce((t, r) => t + num(r.n), 0), edge: edgeNote,
    columns: Object.fromEntries(COLUMNS.map(c => [c, result[c].status + ": " + result[c].reason])) };
  console.log(JSON.stringify(report, null, 2));
  if (!o.dry_run) {
    writeFileSync(DATA, JSON.stringify(next, null, 2) + "\n");
    writeFileSync(DOC, spliceDoc(readFileSync(DOC, "utf8"), render(next)));
    console.log("Updated " + DATA + " and " + DOC);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; }, err => { console.error(err.message); process.exitCode = 2; });
}
