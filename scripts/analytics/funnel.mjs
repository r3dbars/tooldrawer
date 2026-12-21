// Funnel by host and tool: discovery -> activation -> result -> export -> repeat.
// Prints one read-only HogQL query, or reads its saved response locally.
// Aggregates only: the query returns fixed labels and distinct counts, never
// an ID, and the reader drops any row whose labels are not fixed labels.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { ADOPTION_SQL } from "../posthog-scope.mjs";

export const PROJECT_ID = 817129;
export const COLUMNS = ["stage", "source", "host", "client", "tool", "units"];
export const STAGES = ["discovery", "activation", "result", "export", "repeat_base", "repeat"];
export const SOURCES = ["mcp", "card", "web", "cli"];
export const HOSTS = ["claude", "chatgpt", "codex", "other_mcp", "web", "cli"];
export const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const MAX_ROWS = 50000;

const USAGE = `Usage: npm run --silent report:funnel -- --query [--days 7]
       npm run --silent report:funnel -- <saved-response.json> [--by host|tool|client] [--source mcp|card|web|cli] [--json]
       npm run --silent report:funnel -- --demo [--by host|tool|client]`;

// ---- Query ----

const label = expr => `if(match(toString(${expr}), '^[a-z0-9][a-z0-9_-]{0,39}$'), toString(${expr}), 'other')`;
const RETURNED = "('same_day', 'week')";
const BANDED = "('first', 'same_day', 'week', 'month', 'later')";

// Host from the server's view. The client name is self-reported at
// initialize; the HTTP agent and the /mcp/claude edition are weaker hints.
const MCP_HOST = `multiIf(
      c IN ('claude', 'claude-desktop', 'claude-code'), 'claude',
      c IN ('openai', 'chatgpt'), 'chatgpt',
      c = 'codex', 'codex',
      c IN ('unknown', 'other', 'unlisted') AND properties.$mcp_http_client = 'claude', 'claude',
      c IN ('unknown', 'other', 'unlisted') AND properties.$mcp_http_client = 'openai', 'chatgpt',
      c IN ('unknown', 'other', 'unlisted') AND properties.edition = 'focused', 'claude',
      'other_mcp')`;
// Host from a card: the app rendering it, then the signed caller family.
const CARD_HOST = `multiIf(
      a LIKE 'claude%', 'claude', a LIKE 'chatgpt%', 'chatgpt', a = 'codex', 'codex',
      f = 'claude', 'claude', f = 'openai', 'chatgpt', f = 'codex', 'codex',
      'other_mcp')`;
// The local package: a terminal is the CLI; stdio MCP takes the agent's host.
const CLI_HOST = `multiIf(
      properties.surface = 'cli', 'cli',
      properties.agent IN ('claude-code', 'claude'), 'claude',
      properties.agent = 'codex', 'codex',
      'other_mcp')`;

function days(n) {
  if (!Number.isInteger(n) || n < 1 || n > 90) throw Error("--days takes 1 to 90");
  return n;
}

export function funnelQuery({ days: n = 7 } = {}) {
  n = days(n);
  // Each event maps to zero or more stages, with one grouping unit: the MCP
  // session for server events, the random visit for cards and the website,
  // and the event itself for a local run (each run has a fresh ID).
  return `SELECT stage, source, host, arrayJoin([client, 'all']) AS client_key,
       arrayJoin([tool, 'all']) AS tool_key, count(DISTINCT unit) AS units
FROM (
  SELECT arrayJoin(stages) AS stage, source, host, client, tool, unit
  FROM (
    SELECT
      toString(properties.$mcp_client_name) AS c,
      toString(properties.host_app) AS a,
      toString(properties.mcp_family) AS f,
      multiIf(event LIKE '$mcp_%', 'mcp', event = 'tooldrawer_local_run', 'cli',
              properties.surface = 'panel', 'card', 'web') AS source,
      multiIf(source = 'mcp', ${MCP_HOST},
              source = 'cli', ${CLI_HOST},
              source = 'card', ${CARD_HOST},
              'web') AS host,
      multiIf(source = 'mcp', ${label("c")},
              source = 'cli', ${label("properties.agent")},
              ${label("a")}) AS client,
      multiIf(event IN ('$mcp_initialize', '$mcp_tools_list', 'td_page_viewed') OR
                (event = '$mcp_tool_call' AND properties.outcome_category = 'search'), 'all',
              ${label("properties.tool")}) AS tool,
      multiIf(source = 'mcp', toString(properties.$mcp_session_id),
              source = 'cli', toString(uuid),
              toString(distinct_id)) AS unit,
      multiIf(
        event IN ('$mcp_initialize', '$mcp_tools_list'), if(properties.outcome = 'ok', ['discovery'], []),
        event = '$mcp_tool_call', multiIf(properties.outcome_category = 'search', ['discovery'],
                                          properties.outcome_category = 'panel', ['activation'],
                                          properties.outcome_category = 'ok', ['activation', 'result'], []),
        event = 'td_page_viewed', arrayConcat(if(source = 'web', ['discovery'], []),
          multiIf(properties.return_band IN ${RETURNED}, ['repeat_base', 'repeat'],
                  properties.return_band IN ${BANDED}, ['repeat_base'], [])),
        event = 'td_tool_opened', ['activation'],
        event = 'td_run_finished', if(properties.action IN ('ready', 'step_complete'), ['result'], []),
        event = 'td_ttfv', ['result'],
        event = 'td_export', if(properties.action IN ('browser_started', 'host_confirmed'), ['result', 'export'], []),
        event = 'tooldrawer_local_run', arrayConcat(
          if(toString(properties.ok) = 'true', ['activation', 'result'], ['activation']),
          multiIf(properties.return_band IN ${RETURNED}, ['repeat_base', 'repeat'],
                  properties.return_band IN ${BANDED}, ['repeat_base'], [])),
        []) AS stages
    FROM events
    WHERE timestamp >= toStartOfDay(now()) - INTERVAL ${n} DAY AND timestamp < toStartOfDay(now())
      AND ${ADOPTION_SQL}
      AND event IN ('$mcp_initialize', '$mcp_tools_list', '$mcp_tool_call', 'td_page_viewed', 'td_tool_opened',
                    'td_run_finished', 'td_ttfv', 'td_export', 'tooldrawer_local_run')
  )
  WHERE length(stages) > 0
)
GROUP BY stage, source, host, client_key, tool_key
ORDER BY stage, source, host, client_key, tool_key
LIMIT ${MAX_ROWS}`;
}

// ---- Reading a saved response ----

// Accepts the query API shape ({columns, results}), an array of row objects or
// arrays, or the connector's pipe-separated text with the column header.
export function funnelRows(input) {
  let data = input;
  if (typeof data === "string") {
    const text = data.trim();
    if (text.startsWith("{") || text.startsWith("[")) data = JSON.parse(text);
    else return accept(pipeRows(text));
  }
  if (data && !Array.isArray(data)) {
    if (data.hasMore || data.has_more || data.next) throw Error("The response has another page. Narrow --days.");
    const cols = data.columns || COLUMNS;
    data = (data.results || data.rows || []).map(r => (Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i]])) : r));
  } else if (Array.isArray(data)) {
    data = data.map(r => (Array.isArray(r) ? Object.fromEntries(COLUMNS.map((c, i) => [c, r[i]])) : r));
  } else throw Error("Unrecognized response");
  return accept(data);
}

function pipeRows(text) {
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex(l => /^stage\|source\|host\|client(_key)?\|tool(_key)?\|units$/.test(l.trim()));
  if (header < 0) throw Error("Missing the column header " + COLUMNS.join("|"));
  return lines.slice(header + 1).filter(l => l.trim()).map(l => {
    const cells = l.trim().split("|");
    if (cells.length !== COLUMNS.length) throw Error("Incomplete row");
    return Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]]));
  });
}

// Keep a row only when every label is fixed and the count is a whole number.
// Anything else, such as a stray sentence or link, is dropped and counted.
function accept(raw) {
  if (raw.length > MAX_ROWS) throw Error("More than " + MAX_ROWS + " rows. Narrow --days.");
  const rows = [];
  let rejected = 0;
  for (const r of raw) {
    const row = {
      stage: r.stage, source: r.source, host: r.host,
      client: r.client ?? r.client_key, tool: r.tool ?? r.tool_key, units: Number(r.units),
    };
    const ok = STAGES.includes(row.stage) && SOURCES.includes(row.source) && HOSTS.includes(row.host) &&
      LABEL.test(String(row.client)) && LABEL.test(String(row.tool)) && Number.isSafeInteger(row.units) && row.units >= 0;
    if (ok) rows.push(row);
    else rejected++;
  }
  return { rows, rejected };
}

// ---- Summaries ----

const pct = (a, b) => (b > 0 && a != null ? Math.round((100 * a) / b) : null);

// One funnel per (source, key). Distinct units are never summed across tools
// or clients: the query already returns an `all` row for each level.
export function summarize(rows, { by = "host", source } = {}) {
  if (!["host", "tool", "client"].includes(by)) throw Error("--by takes host, tool or client");
  const groups = new Map();
  for (const r of rows) {
    if (source && r.source !== source) continue;
    const keep = by === "host" ? r.client === "all" && r.tool === "all"
      : by === "tool" ? r.client === "all"
      : r.tool === "all";
    if (!keep) continue;
    const key = by === "host" ? [r.source, r.host] : by === "tool" ? [r.source, r.host, r.tool] : [r.source, r.host, r.client];
    const id = key.join("\u0000");
    if (!groups.has(id)) groups.set(id, { source: key[0], host: key[1], ...(by !== "host" && { [by]: key[2] }), stages: {} });
    groups.get(id).stages[r.stage] = r.units;
  }
  return [...groups.values()].map(g => {
    const s = g.stages;
    const out = { source: g.source, host: g.host, ...(by !== "host" && { [by]: g[by] }) };
    for (const st of ["discovery", "activation", "result", "export"]) out[st] = s[st] ?? null;
    out.activation_pct = pct(s.activation, s.discovery);
    out.result_pct = pct(s.result, s.activation);
    out.repeat_7d_pct = pct(s.repeat ?? 0, s.repeat_base);
    out.repeat_base = s.repeat_base ?? null;
    return out;
  }).sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) ||
    HOSTS.indexOf(a.host) - HOSTS.indexOf(b.host) || (b.activation ?? 0) - (a.activation ?? 0) ||
    String(a[by] ?? "").localeCompare(String(b[by] ?? "")));
}

const UNIT = { mcp: "MCP sessions", card: "card visits", web: "web visits", cli: "local runs" };

export function render(summary, { by = "host", rejected = 0 } = {}) {
  const cols = ["source", "host", ...(by !== "host" ? [by] : []), "discovery", "activation", "result", "export",
    "activation_pct", "result_pct", "repeat_7d_pct", "repeat_base"];
  const cell = v => (v === null || v === undefined ? "-" : String(v));
  const widths = cols.map(c => Math.max(c.length, ...summary.map(r => cell(r[c]).length)));
  const line = vals => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  const out = [line(cols), line(widths.map(w => "-".repeat(w))), ...summary.map(r => line(cols.map(c => cell(r[c]))))];
  out.push("", "Units: " + SOURCES.map(s => `${s} = ${UNIT[s]}`).join(", ") + ". Do not add sources together.");
  out.push("'-' means the source has no signal for that stage. Repeat is measured only for opted-in web visits and opted-in local runs.");
  if (rejected) out.push(`Dropped ${rejected} rows with an unknown stage, source, host or non-label value.`);
  return out.join("\n");
}

// ---- Synthetic example ----

export function demoRows() {
  const r = (stage, source, host, client, tool, units) => ({ stage, source, host, client, tool, units });
  return [
    r("discovery", "mcp", "claude", "all", "all", 120), r("activation", "mcp", "claude", "all", "all", 64),
    r("activation", "mcp", "claude", "all", "voice", 40), r("activation", "mcp", "claude", "all", "transcribe", 30),
    r("result", "mcp", "claude", "all", "all", 6),
    r("discovery", "mcp", "chatgpt", "all", "all", 80), r("activation", "mcp", "chatgpt", "all", "all", 31),
    r("activation", "mcp", "chatgpt", "all", "voice", 31),
    r("discovery", "mcp", "codex", "all", "all", 9), r("activation", "mcp", "codex", "all", "all", 2),
    r("activation", "card", "claude", "all", "all", 41), r("result", "card", "claude", "all", "all", 29),
    r("export", "card", "claude", "all", "all", 11), r("activation", "card", "claude", "all", "voice", 25),
    r("result", "card", "claude", "all", "voice", 20), r("export", "card", "claude", "all", "voice", 6),
    r("activation", "card", "chatgpt", "all", "all", 22), r("result", "card", "chatgpt", "all", "all", 14),
    r("export", "card", "chatgpt", "all", "all", 3),
    r("discovery", "web", "web", "all", "all", 900), r("activation", "web", "web", "all", "all", 310),
    r("result", "web", "web", "all", "all", 190), r("export", "web", "web", "all", "all", 70),
    r("repeat_base", "web", "web", "all", "all", 140), r("repeat", "web", "web", "all", "all", 35),
    r("activation", "cli", "cli", "all", "all", 18), r("result", "cli", "cli", "all", "all", 16),
    r("repeat_base", "cli", "cli", "all", "all", 18), r("repeat", "cli", "cli", "all", "all", 9),
    r("activation", "cli", "claude", "all", "all", 12), r("result", "cli", "claude", "all", "all", 11),
  ];
}

// ---- CLI ----

export function parseArgs(argv) {
  const opts = { files: [], by: "host", days: 7 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw Error(a + " needs a value");
      return v;
    };
    if (a === "--query") opts.query = true;
    else if (a === "--demo") opts.demo = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--days") opts.days = days(Number(value()));
    else if (a === "--by") opts.by = value();
    else if (a === "--source") opts.source = value();
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else opts.files.push(a);
  }
  if (!["host", "tool", "client"].includes(opts.by)) throw Error("--by takes host, tool or client");
  if (opts.source !== undefined && !SOURCES.includes(opts.source)) throw Error("--source takes " + SOURCES.join(", "));
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help || (!opts.query && !opts.demo && !opts.files.length)) return console.log(USAGE);
  if (opts.query) {
    console.log(`-- Run read-only in PostHog project ${PROJECT_ID}. Save the full response in ignored dist/funnel.json.`);
    return console.log(funnelQuery({ days: opts.days }));
  }
  const { rows, rejected } = opts.demo ? { rows: demoRows(), rejected: 0 } : funnelRows(await readFile(opts.files[0], "utf8"));
  const summary = summarize(rows, opts);
  if (opts.json) return console.log(JSON.stringify({ by: opts.by, rejected, rows: summary }, null, 2));
  if (opts.demo) console.log("Synthetic example, not real traffic.\n");
  console.log(render(summary, { by: opts.by, rejected }));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    console.error(USAGE);
    process.exitCode = 1;
  });
}
