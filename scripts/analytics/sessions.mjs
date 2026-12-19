// Show what happened in individual visits. Prints read-only queries or reads a
// saved export locally. No credentials, network or model access.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { HOST_APPS, MODEL_STAGES } from "../../src/telemetry/vocab.js";

export const PROJECT_ID = 817129;
export const MAX_ROWS = 20000;
const DEFAULT_SINCE = "24h";
const DEFAULT_LIMIT = 20;

// Device and build context, shown once per visit.
const HEADER = ["host_app", "platform", "os_major", "browser", "major", "app_build", "backend", "gpu_vendor", "surface", "webview", "release", "debug"];
// Shown first on error lines.
const ERROR_FIELDS = ["err_name", "err_code", "status", "err_msg"];
// Everything else the timeline can show, in display order. err_msg stays last
// in the projection so a pipe inside a message cannot shift other columns.
const DETAIL = [
  "tool", "mode", "model_id", "model", "requested", "stage", "problem", "ms", "load_ms", "fetch_ms", "verify_ms",
  "decode_ms", "session_ms", "first_infer_ms", "handshake_ms", "bytes_mb", "cache", "attempt", "fallback", "online",
  "warm", "voice_id", "on", "rate_pct", "position_s", "jump_s", "direction", "drag", "drag_ms", "chars",
  "chars_added", "chars_removed", "index", "count", "format", "run", "call_id",
  "$mcp_tool_name", "$mcp_client_name", "$mcp_is_error", "$mcp_duration_ms", "route", "outcome",
  "outcome_category", "jsonrpc_code",
];
const ENVELOPE = ["action", "view_id", "seq", "elapsed_ms", "edition", "client", "audit_release"];
export const columns = ["uuid", "timestamp", "distinct_id", "event",
  ...ENVELOPE, ...HEADER, ...DETAIL, "err_name", "err_code", "status", "err_msg"];
const SHORT = new Set(["run", "call_id"]);
const NUMERIC = new Set(["os_major", "major", "seq", "elapsed_ms", "ms", "load_ms", "fetch_ms", "verify_ms", "decode_ms",
  "session_ms", "first_infer_ms", "handshake_ms", "bytes_mb", "attempt", "rate_pct", "position_s", "jump_s", "drag_ms",
  "chars", "chars_added", "chars_removed", "index", "count", "status", "$mcp_duration_ms", "jsonrpc_code"]);
const BOOLEAN = new Set(["cache", "fallback", "online", "warm", "on", "drag", "webview", "debug", "$mcp_is_error"]);
const FAILED_RUN = ["failed", "timeout", "blocked"];

const USAGE = `Usage: npm run analytics:sessions -- --query|--cf [filters]
       npm run analytics:sessions -- export.json [filters] [--json]
Filters: --debug  --visit <uuid|8-char prefix>  --host <host_app>  --tool <id>
         --since 2h|24h|7d  --errors  --release <sha|local>  --no-local  --limit <visits>`;

// ---- Arguments ----

const VISIT_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
const TOOL_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const RELEASE_RE = /^(?:[a-f0-9]{7,40}|local)$/;
const SINCE_RE = /^(\d{1,3})([mhd])$/;

export function parseArgs(argv) {
  const opts = { since: DEFAULT_SINCE, limit: DEFAULT_LIMIT, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw Error(a + " needs a value");
      return v;
    };
    if (a === "--query") opts.query = true;
    else if (a === "--cf") opts.cf = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--debug") opts.debug = true;
    else if (a === "--errors") opts.errors = true;
    else if (a === "--no-local") opts.noLocal = true;
    else if (a === "--visit") opts.visit = value().toLowerCase();
    else if (a === "--host") opts.host = value();
    else if (a === "--tool") opts.tool = value();
    else if (a === "--since") opts.since = value();
    else if (a === "--release") opts.release = value().toLowerCase();
    else if (a === "--limit") opts.limit = Number(value());
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else opts.files.push(a);
  }
  validate(opts);
  return opts;
}

// Every value that reaches a query is checked against a fixed pattern or list.
function validate(o) {
  if (o.visit !== undefined && !VISIT_RE.test(o.visit)) throw Error("--visit takes a visit UUID or its 8-character prefix");
  if (o.host !== undefined && !HOST_APPS.includes(o.host)) throw Error("--host takes one of " + HOST_APPS.join(", "));
  if (o.tool !== undefined && !TOOL_RE.test(o.tool)) throw Error("--tool takes a tool ID");
  if (o.release !== undefined && !RELEASE_RE.test(o.release)) throw Error("--release takes a commit SHA or local");
  if (!SINCE_RE.test(o.since)) throw Error("--since takes a number and m, h or d, for example 2h or 7d");
  if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 200) throw Error("--limit takes 1 to 200 visits");
  if (o.release === "local" && o.noLocal) throw Error("--release local and --no-local contradict each other");
  if ((o.query || o.cf) && o.files.length) throw Error("Queries take no export file");
  if (!o.query && !o.cf && o.files.length !== 1) throw Error("Give one export file, --query or --cf");
}

function interval(since) {
  const [, n, unit] = SINCE_RE.exec(since);
  return { n: Number(n), unit: { m: "MINUTE", h: "HOUR", d: "DAY" }[unit] };
}

// ---- Queries ----

const lit = s => "'" + s + "'";
const prop = k => "properties.`" + k + "`";

// Read-only HogQL for PostHog project 817129. Picks the most recent matching
// visits, returns all their td_* events, plus $mcp_* server events whose call_id
// matches one of those visits. Rows come grouped by visit, then view, then seq.
export function sessionsQuery(opts = {}) {
  const o = { since: DEFAULT_SINCE, limit: DEFAULT_LIMIT, ...opts };
  validate({ ...o, files: [], query: true });
  const { n, unit } = interval(o.since);
  const window = "timestamp >= now() - INTERVAL " + n + " " + unit;
  const where = ["startsWith(event, 'td_')", window];
  if (o.visit) where.push(o.visit.length === 8 ? "distinct_id LIKE " + lit(o.visit + "%") : "distinct_id = " + lit(o.visit));
  // A visit matches when any of its events matches each filter, as in the reader.
  const having = [];
  if (o.debug) having.push("countIf(" + prop("debug") + " = true) > 0");
  if (o.host) having.push("countIf(" + prop("host_app") + " = " + lit(o.host) + ") > 0");
  if (o.tool) having.push("countIf(" + prop("tool") + " = " + lit(o.tool) + ") > 0");
  if (o.release) having.push("countIf(" + prop("release") + " = " + lit(o.release) + ") > 0");
  if (o.noLocal) having.push("countIf(" + prop("release") + " = 'local') = 0");
  if (o.errors) having.push("countIf(event = 'td_error' OR event = 'td_model_load' AND " + prop("action") + " = 'failed'" +
    " OR event = 'td_run_finished' AND " + prop("action") + " IN (" + FAILED_RUN.map(lit).join(", ") + ")) > 0");
  const picked = [
    "SELECT distinct_id FROM events",
    "    WHERE " + where.join("\n      AND "),
    "    GROUP BY distinct_id",
    ...(having.length ? ["    HAVING " + having.join("\n      AND ")] : []),
    "    ORDER BY max(timestamp) DESC LIMIT " + o.limit,
  ].join("\n");
  const visitEvents = "startsWith(event, 'td_') AND " + window + " AND distinct_id IN (\n    " + picked + ")";
  return [
    "-- ToolDrawer sessions, PostHog project " + PROJECT_ID + ". Read-only.",
    "SELECT uuid, timestamp, distinct_id, event,",
    columns.slice(4).map(k => "  " + prop(k) + " AS `" + k + "`").join(",\n"),
    "FROM events",
    "WHERE " + window,
    "  AND (",
    "  (" + visitEvents + ")",
    "  OR (startsWith(event, '$mcp_') AND " + prop("call_id") + " IS NOT NULL",
    "    AND toString(" + prop("call_id") + ") IN (",
    "    SELECT toString(" + prop("call_id") + ") FROM events",
    "    WHERE " + prop("call_id") + " IS NOT NULL AND " + visitEvents.replace(/\n/g, "\n  ") + "))",
    "  )",
    "ORDER BY distinct_id, " + prop("view_id") + ", " + prop("seq") + ", timestamp, uuid",
    "LIMIT " + (MAX_ROWS + 1),
  ].join("\n");
}

// Cloudflare Analytics Engine SQL for the MCP side (dataset tooldrawer_mcp).
// The dataset has no visit or call ID, so it can only be narrowed by time,
// tool and release. Blob layout as documented in docs/telemetry-reference.md.
export function cfQuery(opts = {}) {
  const o = { since: DEFAULT_SINCE, limit: DEFAULT_LIMIT, ...opts };
  validate({ ...o, files: [], cf: true });
  const { n, unit } = interval(o.since);
  const where = ["timestamp >= now() - INTERVAL '" + n + "' " + unit];
  if (o.tool) where.push("blob3 = " + lit(o.tool));
  if (o.release) where.push("blob9 = " + lit(o.release));
  else if (o.noLocal) where.push("blob9 != 'local'");
  where.push("blob9 NOT LIKE 'audit-%'");
  return [
    "-- ToolDrawer MCP requests, Cloudflare Analytics Engine. Weighted for sampling.",
    "-- No visit or call ID is stored here; match PostHog $mcp_* events by time, tool and client.",
    "SELECT toStartOfInterval(timestamp, INTERVAL '1' MINUTE) AS minute,",
    "       index1 AS edition, blob1 AS method, blob2 AS route,",
    "       blob3 AS tool, blob4 AS outcome, blob5 AS client,",
    "       blob6 AS evidence, blob7 AS input_kind, blob8 AS top_match,",
    "       blob9 AS release, blob10 AS batch,",
    "       sum(_sample_interval) AS requests,",
    "       max(double1) AS max_handler_ms, max(double3) AS max_http_status",
    "FROM tooldrawer_mcp",
    "WHERE " + where.join("\n  AND "),
    "GROUP BY minute, edition, method, route, tool, outcome, client, evidence, input_kind, top_match, release, batch",
    "ORDER BY minute DESC, requests DESC",
    "LIMIT 2000",
  ].join("\n");
}

// ---- Reading exports ----

function coerce(k, v) {
  if (v === "" || v === "(null)" || v === "null") return undefined;
  if (typeof v !== "string") return v;
  if (NUMERIC.has(k) && /^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  if (BOOLEAN.has(k) && /^(?:true|false)$/i.test(v)) return v.toLowerCase() === "true";
  return v;
}

// Pipe tables from the PostHog connector. err_msg is the last column, so any
// extra pipes on a line belong to it.
function pipeRows(text) {
  const lines = text.trimEnd().split(/\r?\n/);
  const start = lines.findIndex(l => l.startsWith("uuid|timestamp|distinct_id|event|"));
  if (start < 0) throw Error("No header row in the connector export");
  const head = lines[start].split("|");
  return lines.slice(start + 1).filter(l => l.trim()).map(line => {
    const cells = line.split("|");
    if (cells.length < head.length) throw Error("Incomplete connector export row");
    if (cells.length > head.length) cells.splice(head.length - 1, Infinity, cells.slice(head.length - 1).join("|"));
    return Object.fromEntries(head.map((k, i) => [k, cells[i]]));
  });
}

// Accepts event arrays, flat rows, {columns, results} and connector pipe tables.
export function sessionRows(input) {
  if (typeof input === "string") input = { results: input };
  if (input?.hasMore || input?.next) throw Error("The export has another page. Narrow the window or the filters.");
  let data = typeof input?.results === "string" ? pipeRows(input.results) : Array.isArray(input) ? input : input?.results;
  if (!Array.isArray(data)) throw Error("Expected an event array, rows or a connector table");
  if (data.length > MAX_ROWS) throw Error("More than " + MAX_ROWS + " rows. Narrow the window or the filters.");
  const cols = Array.isArray(input?.columns) ? input.columns : null;
  const out = [], seen = new Set();
  let skipped = 0;
  for (let row of data) {
    if (Array.isArray(row)) {
      if (!cols || row.length !== cols.length) throw Error("Incomplete export row");
      row = Object.fromEntries(cols.map((k, i) => [k, row[i]]));
    }
    if (!row || typeof row !== "object") { skipped++; continue; }
    let p = row.properties ?? row;
    if (typeof p === "string") { try { p = JSON.parse(p); } catch { skipped++; continue; } }
    const { event, timestamp } = row;
    const uuid = row.uuid ?? row.id;
    const t = Date.parse(timestamp);
    if (typeof event !== "string" || !(event.startsWith("td_") || event.startsWith("$mcp_")) || !Number.isFinite(t) ||
        (uuid != null && seen.has(uuid))) { skipped++; continue; }
    if (uuid != null) seen.add(uuid);
    const props = {};
    for (const k of columns.slice(4)) {
      const v = coerce(k, p[k]);
      if (v !== undefined && v !== null) props[k] = v;
    }
    const distinct_id = row.distinct_id ?? p.distinct_id;
    out.push({ uuid, event, timestamp, t, distinct_id: distinct_id == null ? undefined : String(distinct_id), properties: props });
  }
  return { events: out, skipped };
}

// ---- Timelines ----

const isFailure = e =>
  e.event === "td_error" ||
  e.event === "td_model_load" && e.properties.action === "failed" ||
  e.event === "td_run_finished" && FAILED_RUN.includes(e.properties.action) ||
  e.event.startsWith("$mcp_") && e.properties.$mcp_is_error === true;

function matches(visit, o) {
  const ev = visit.events.filter(e => e.event.startsWith("td_"));
  const any = f => ev.some(e => f(e.properties));
  if (o.visit && !visit.visit.startsWith(o.visit)) return false;
  if (o.debug && !any(p => p.debug === true)) return false;
  if (o.host && !any(p => p.host_app === o.host)) return false;
  if (o.tool && !any(p => p.tool === o.tool)) return false;
  if (o.release && !any(p => p.release === o.release)) return false;
  if (o.noLocal && any(p => p.release === "local")) return false;
  if (o.errors && !visit.events.some(isFailure)) return false;
  return true;
}

function header(events) {
  const h = {};
  for (const k of HEADER) {
    const values = [...new Set(events.map(e => e.properties[k]).filter(v => v !== undefined && v !== ""))];
    if (values.length) h[k] = values.length === 1 ? values[0] : values;
  }
  return h;
}

function fieldsOf(e) {
  const p = e.properties, f = {};
  const order = isFailure(e) ? [...ERROR_FIELDS, ...DETAIL] : [...DETAIL, ...ERROR_FIELDS];
  for (const k of order) {
    if (p[k] === undefined || k in f) continue;
    f[k] = SHORT.has(k) && typeof p[k] === "string" && p[k].length > 8 ? p[k].slice(0, 8) : p[k];
  }
  return f;
}

// Order within a view by seq, and views by their first event.
function ordered(events) {
  const viewStart = new Map();
  for (const e of events) {
    const v = e.properties.view_id ?? "";
    if (!viewStart.has(v) || e.t < viewStart.get(v)) viewStart.set(v, e.t);
  }
  const key = e => e.properties.view_id ? viewStart.get(e.properties.view_id) : e.t;
  return events.slice().sort((a, b) =>
    key(a) - key(b) ||
    (a.properties.view_id && a.properties.view_id === b.properties.view_id
      ? (a.properties.seq ?? 0) - (b.properties.seq ?? 0) : a.t - b.t) ||
    String(a.uuid).localeCompare(String(b.uuid)));
}

function summary(events) {
  const failures = events.filter(isFailure);
  const first = failures[0];
  const stages = [];
  for (const e of events) {
    if (e.event !== "td_model_load") continue;
    const s = (e.properties.model_id ?? "model") + ":" + e.properties.action;
    if (!stages.includes(s)) stages.push(s);
  }
  const deepest = {};
  for (const e of events) {
    if (e.event !== "td_model_load") continue;
    const id = e.properties.model_id ?? "model", i = MODEL_STAGES.indexOf(e.properties.action);
    if (i >= 0 && (deepest[id] === undefined || i > MODEL_STAGES.indexOf(deepest[id]) || e.properties.action === "failed")) deepest[id] = e.properties.action;
  }
  const finished = {};
  for (const e of events) if (e.event === "td_run_finished") finished[e.properties.action] = (finished[e.properties.action] ?? 0) + 1;
  return {
    first_error: first ? { offset_s: null, event: first.event, action: first.properties.action,
      ...Object.fromEntries(ERROR_FIELDS.filter(k => first.properties[k] !== undefined).map(k => [k, first.properties[k]])),
      ...(first.properties.model_id && { model_id: first.properties.model_id }),
      ...(first.properties.tool && { tool: first.properties.tool }) } : null,
    errors: failures.length,
    model_stages: stages,
    model_last_stage: deepest,
    runs_started: events.filter(e => e.event === "td_run_started").length,
    runs_finished: finished,
    mcp_calls: events.filter(e => e.event.startsWith("$mcp_")).length,
  };
}

// Group events into visits. $mcp_* events join the visit whose td_* events
// carry the same call_id; unmatched server events are counted, not shown.
export function sessions(events, opts = {}) {
  const byVisit = new Map(), callVisit = new Map(), mcp = [];
  for (const e of events) {
    if (e.event.startsWith("$mcp_")) { mcp.push(e); continue; }
    const v = e.distinct_id ?? "unknown";
    if (!byVisit.has(v)) byVisit.set(v, []);
    byVisit.get(v).push(e);
    if (e.properties.call_id != null) callVisit.set(String(e.properties.call_id), v);
  }
  let unmatched_mcp = 0;
  for (const e of mcp) {
    const v = e.properties.call_id != null && callVisit.get(String(e.properties.call_id));
    if (v) byVisit.get(v).push(e);
    else unmatched_mcp++;
  }
  const visits = [];
  for (const [visit, list] of byVisit) {
    const evs = ordered(list);
    const start = Math.min(...evs.map(e => e.t));
    const row = { visit, short: visit.slice(0, 8), started: new Date(start).toISOString(), events: evs };
    if (!matches(row, opts)) continue;
    let view;
    row.header = header(evs.filter(e => e.event.startsWith("td_")));
    row.views = new Set(evs.map(e => e.properties.view_id).filter(Boolean)).size;
    row.timeline = evs.map(e => {
      const line = {
        offset_s: Math.round((e.t - start) / 100) / 10,
        event: e.event, action: e.properties.action ?? null,
        ...(e.properties.view_id && e.properties.view_id !== view && { view: e.properties.view_id.slice(0, 8) }),
        ...(e.properties.seq !== undefined && { seq: e.properties.seq }),
        error: isFailure(e),
        fields: fieldsOf(e),
      };
      if (e.properties.view_id) view = e.properties.view_id;
      return line;
    });
    row.summary = summary(evs);
    if (row.summary.first_error) row.summary.first_error.offset_s = row.timeline.find(l => l.error)?.offset_s ?? null;
    delete row.events;
    visits.push(row);
  }
  visits.sort((a, b) => b.started.localeCompare(a.started));
  return { visits: visits.slice(0, opts.limit ?? Infinity), unmatched_mcp };
}

const show = v => Array.isArray(v) ? v.join(",") : typeof v === "string" && /\s/.test(v) ? JSON.stringify(v) : String(v);

export function formatSessions({ visits, unmatched_mcp }, { color = false } = {}) {
  const red = s => color ? "\x1b[31m" + s + "\x1b[0m" : s;
  const out = [];
  if (!visits.length) out.push("No matching visits in this export.");
  for (const v of visits) {
    const h = v.header;
    const parts = [
      h.host_app && "host_app=" + show(h.host_app),
      (h.platform || h.os_major !== undefined) && "platform=" + show(h.platform ?? "?") + "/" + show(h.os_major ?? "?"),
      (h.browser || h.major !== undefined) && "browser=" + show(h.browser ?? "?") + "/" + show(h.major ?? "?"),
      ...["app_build", "backend", "gpu_vendor", "surface", "release", "webview", "debug"].map(k => h[k] !== undefined && k + "=" + show(h[k])),
    ].filter(Boolean);
    out.push("== visit " + v.short + "  " + v.started + "  views=" + v.views);
    out.push("   " + (parts.join("  ") || "no device fields (basic or older report)"));
    for (const l of v.timeline) {
      if (l.view) out.push("   -- view " + l.view);
      const fields = Object.entries(l.fields).map(([k, val]) => k + "=" + show(val)).join(" ");
      const text = ("+" + l.offset_s.toFixed(1) + "s").padStart(9) + "  " + (l.error ? "!! " : "") + l.event +
        (l.action ? " " + l.action : "") + (fields ? "  " + fields : "");
      out.push(l.error ? red(text) : text);
    }
    const s = v.summary;
    const fe = s.first_error;
    out.push("   summary: " + (fe
      ? "first error +" + fe.offset_s.toFixed(1) + "s " + fe.event + " " + (fe.action ?? "") +
        ERROR_FIELDS.filter(k => fe[k] !== undefined).map(k => " " + k + "=" + show(fe[k])).join("") + " (" + s.errors + " total)"
      : "no errors"));
    const models = Object.entries(s.model_last_stage).map(([m, st]) => m + "→" + st).join(", ");
    out.push("   models: " + (models || "none loaded") + "   runs: " + s.runs_started + " started, " +
      (Object.entries(s.runs_finished).map(([a, c]) => c + " " + a).join(", ") || "0 finished") +
      (s.mcp_calls ? "   mcp events: " + s.mcp_calls : ""));
    out.push("");
  }
  if (unmatched_mcp) out.push(unmatched_mcp + " $mcp_* events had no matching visit call_id.");
  return out.join("\n").trimEnd();
}

// ---- CLI ----

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.query) console.log(sessionsQuery(opts));
    if (opts.cf) console.log((opts.query ? "\n" : "") + cfQuery(opts));
    if (!opts.query && !opts.cf) {
      const text = await readFile(opts.files[0], "utf8");
      let input;
      try { input = JSON.parse(text); } catch { input = text; }
      const { events, skipped } = sessionRows(input);
      const result = sessions(events, opts);
      if (opts.json) console.log(JSON.stringify({ source: "export", accepted: events.length, skipped, ...result }, null, 2));
      else console.log(formatSessions(result, { color: process.stdout.isTTY }) + (skipped ? "\n" + skipped + " rows skipped." : ""));
    }
  } catch (err) {
    console.error((err?.message ? err.message + "\n" : "") + USAGE);
    process.exitCode = 1;
  }
}
