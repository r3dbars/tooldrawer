// Funnel by host and tool: discovery -> opened -> started -> finished -> export -> repeat.
// Prints one read-only HogQL query, or reads its saved response locally.
// Aggregates only: the query returns fixed labels and distinct counts, never
// an ID, and the reader drops any row whose labels are not fixed labels.
//
// Web and card conversion is opened (td_tool_opened) -> started (td_run_started)
// -> finished (a successful run). Live catalog tools are counted separately
// from retired/legacy IDs so live rates are not inflated by old tool pages.
import { readFile } from "node:fs/promises";
import { guardArgs, isMain } from "../args.mjs";
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { savedRows } from "./export.mjs";
import { LIVE_TOOL_LABELS, catalogKind, isAggregateTool, sqlStringList } from "./tool-labels.mjs";

export const PROJECT_ID = 817129;
export const COLUMNS = ["stage", "source", "host", "client", "tool", "units"];
export const STAGES = ["discovery", "opened", "started", "finished", "export", "repeat_base", "repeat"];
export const SOURCES = ["mcp", "card", "web", "cli"];
export const HOSTS = ["claude", "chatgpt", "codex", "other_mcp", "web", "cli"];
export const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const MAX_ROWS = 50000;
// Saved responses from before opened/started/finished still parse.
const LEGACY_STAGE = { activation: "opened", result: "finished" };

const USAGE = `Usage: npm run --silent report:funnel -- --query [--days 7]
       npm run --silent report:funnel -- <saved-response.json> [--by host|tool|client] [--source mcp|card|web|cli] [--json]
       npm run --silent report:funnel -- --demo [--by host|tool|client]`;

// ---- Query ----

const label = expr => `if(match(toString(${expr}), '^[a-z0-9][a-z0-9_-]{0,39}$'), toString(${expr}), 'other')`;
const RETURNED = "('same_day', 'week')";
const BANDED = "('first', 'same_day', 'week', 'month', 'later')";
const LIVE_SQL = sqlStringList(LIVE_TOOL_LABELS);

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
  // Website activation is td_tool_opened (panel open). Cards and the CLI
  // already have input, so theirs is closer to a start; web result_pct is
  // open→finish. td_run_started is not a funnel stage.
  // tool_key is the specific tool, `all` (every id), and `live` or `retired`
  // so live conversion is a distinct count, not a sum of per-tool rows.
  return `SELECT stage, source, host, arrayJoin([client, 'all']) AS client_key,
       arrayJoin(if(tool = 'all', ['all'], [tool, 'all', catalog])) AS tool_key, count(DISTINCT unit) AS units
FROM (
  SELECT arrayJoin(stages) AS stage, source, host, client, tool, catalog, unit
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
      if(tool IN ${LIVE_SQL}, 'live', 'retired') AS catalog,
      multiIf(source = 'mcp', toString(properties.$mcp_session_id),
              source = 'cli', toString(uuid),
              toString(distinct_id)) AS unit,
      multiIf(
        event IN ('$mcp_initialize', '$mcp_tools_list'), if(properties.outcome = 'ok', ['discovery'], []),
        event = '$mcp_tool_call', multiIf(properties.outcome_category = 'search', ['discovery'],
                                          properties.outcome_category = 'panel', ['opened'],
                                          properties.outcome_category = 'ok', ['opened', 'started', 'finished'], []),
        event = 'td_page_viewed', arrayConcat(if(source = 'web', ['discovery'], []),
          multiIf(properties.return_band IN ${RETURNED}, ['repeat_base', 'repeat'],
                  properties.return_band IN ${BANDED}, ['repeat_base'], [])),
        event = 'td_tool_opened', ['opened'],
        event = 'td_run_started', ['started'],
        event = 'td_run_finished', if(properties.action IN ('ready', 'step_complete'), ['finished'], []),
        event = 'td_ttfv', ['finished'],
        event = 'td_export', if(properties.action IN ('browser_started', 'host_confirmed'), ['finished', 'export'], []),
        event = 'tooldrawer_local_run', arrayConcat(
          if(toString(properties.ok) = 'true', ['opened', 'started', 'finished'], ['opened', 'started']),
          multiIf(properties.return_band IN ${RETURNED}, ['repeat_base', 'repeat'],
                  properties.return_band IN ${BANDED}, ['repeat_base'], [])),
        []) AS stages
    FROM events
    WHERE timestamp >= toStartOfDay(now()) - INTERVAL ${n} DAY AND timestamp < toStartOfDay(now())
      AND ${ADOPTION_SQL}
      AND event IN ('$mcp_initialize', '$mcp_tools_list', '$mcp_tool_call', 'td_page_viewed', 'td_tool_opened',
                    'td_run_started', 'td_run_finished', 'td_ttfv', 'td_export', 'tooldrawer_local_run')
  )
  WHERE length(stages) > 0
)
GROUP BY stage, source, host, client_key, tool_key
ORDER BY stage, source, host, client_key, tool_key
LIMIT ${MAX_ROWS}`;
}

// ---- Reading a saved response ----

// Keep a row only when every label is fixed and the count is a whole number.
// Anything else, such as a stray sentence or link, is dropped and counted.
export function funnelRows(input) {
  const raw = savedRows(input, COLUMNS);
  if (raw.length > MAX_ROWS) throw Error("More than " + MAX_ROWS + " rows. Narrow --days.");
  const rows = [];
  let rejected = 0;
  for (const r of raw) {
    const stage = LEGACY_STAGE[r.stage] ?? r.stage;
    const row = {
      stage, source: r.source, host: r.host,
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
const CONV = ["opened", "started", "finished", "export"];
const SOURCE_STAGES = {
  mcp: new Set(["discovery", "opened", "started", "finished"]),
  card: new Set(["opened", "started", "finished", "export"]),
  web: new Set(["discovery", "opened", "started", "finished", "export", "repeat_base", "repeat"]),
  cli: new Set(["opened", "started", "finished", "repeat_base", "repeat"]),
};

function convCount(source, conv, split, stage) {
  if (!SOURCE_STAGES[source]?.has(stage)) return null;
  if (split) return conv[stage] ?? 0;
  return conv[stage] ?? null;
}

function rates(out, opened, started, finished) {
  out.opened_pct = pct(opened, out.discovery);
  out.started_pct = pct(started, opened);
  out.finished_pct = started == null ? pct(finished, opened) : pct(finished, started);
}

function hostRow(g, by) {
  const catalogs = g.catalogs;
  const split = Boolean(catalogs.live || catalogs.retired);
  const all = catalogs.all || {};
  const conv = split ? (catalogs.live || {}) : all;
  const out = { source: g.source, host: g.host, ...(by !== "host" && { [by]: g[by] }), catalog: split ? "live" : "all" };
  out.discovery = SOURCE_STAGES[g.source]?.has("discovery") ? (all.discovery ?? (split ? 0 : null)) : null;
  for (const st of CONV) out[st] = convCount(g.source, conv, split, st);
  out.opened_any = all.opened ?? null;
  out.opened_retired = split ? (catalogs.retired?.opened ?? 0) : null;
  rates(out, out.opened, out.started, out.finished);
  out.repeat_7d_pct = pct(all.repeat ?? 0, all.repeat_base);
  out.repeat_base = all.repeat_base ?? null;
  return out;
}

function toolRow(g) {
  const s = g.stages;
  const out = { source: g.source, host: g.host, tool: g.tool, catalog: catalogKind(g.tool) };
  out.discovery = s.discovery ?? null;
  for (const st of CONV) out[st] = s[st] ?? null;
  rates(out, out.opened, out.started, out.finished);
  out.repeat_7d_pct = pct(s.repeat ?? 0, s.repeat_base);
  out.repeat_base = s.repeat_base ?? null;
  return out;
}

// One funnel per (source, key). Distinct units are never summed across tools
// or clients: the query already returns an `all` row, and a `live` row that
// excludes retired/legacy IDs. Host and client views use live conversion.
export function summarize(rows, { by = "host", source } = {}) {
  if (!["host", "tool", "client"].includes(by)) throw Error("--by takes host, tool or client");
  const groups = new Map();
  for (const r of rows) {
    if (source && r.source !== source) continue;
    const keep = by === "host" ? r.client === "all" && isAggregateTool(r.tool)
      : by === "tool" ? r.client === "all"
      : isAggregateTool(r.tool);
    if (!keep) continue;
    const key = by === "host" ? [r.source, r.host] : by === "tool" ? [r.source, r.host, r.tool] : [r.source, r.host, r.client];
    const id = key.join("\u0000");
    if (by === "tool") {
      if (!groups.has(id)) groups.set(id, { source: key[0], host: key[1], tool: key[2], stages: {} });
      groups.get(id).stages[r.stage] = r.units;
      continue;
    }
    if (!groups.has(id)) groups.set(id, { source: key[0], host: key[1], ...(by !== "host" && { [by]: key[2] }), catalogs: {} });
    const bucket = groups.get(id).catalogs[r.tool] ??= {};
    bucket[r.stage] = r.units;
  }
  return [...groups.values()].map(g => (by === "tool" ? toolRow(g) : hostRow(g, by))).sort((a, b) =>
    SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) ||
    HOSTS.indexOf(a.host) - HOSTS.indexOf(b.host) ||
    (b.opened ?? 0) - (a.opened ?? 0) ||
    String(a[by] ?? "").localeCompare(String(b[by] ?? "")));
}

const UNIT = { mcp: "MCP sessions", card: "card visits", web: "web visits", cli: "local runs" };

export function render(summary, { by = "host", rejected = 0 } = {}) {
  const cols = ["source", "host", ...(by !== "host" ? [by] : []), ...(by === "tool" ? ["catalog"] : []),
    "discovery", "opened", "started", "finished", "export",
    "opened_pct", "started_pct", "finished_pct", "repeat_7d_pct", "repeat_base"];
  const cell = v => (v === null || v === undefined ? "-" : String(v));
  const widths = cols.map(c => Math.max(c.length, ...summary.map(r => cell(r[c]).length)));
  const line = vals => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  const out = [line(cols), line(widths.map(w => "-".repeat(w))), ...summary.map(r => line(cols.map(c => cell(r[c]))))];
  out.push("", "Units: " + SOURCES.map(s => `${s} = ${UNIT[s]}`).join(", ") + ". Do not add sources together.");
  out.push("opened is td_tool_opened (web/card) or an MCP panel offer. started is td_run_started. finished is a successful run.");
  out.push("started_pct is open-to-start; finished_pct is start-to-finish. Live conversion uses live catalog tools, not retired IDs.");
  out.push("'-' means the source has no signal for that stage. Repeat is measured only for opted-in web visits and opted-in local runs.");
  for (const r of summary) {
    if ((r.opened_retired ?? 0) > 0 && r.opened_any != null)
      out.push(`${r.source}/${r.host}: opened_any ${r.opened_any} (${r.opened} live, ${r.opened_retired} retired/legacy).`);
  }
  if (rejected) out.push(`Dropped ${rejected} rows with an unknown stage, source, host or non-label value.`);
  return out.join("\n");
}

// ---- Synthetic example ----

export function demoRows() {
  const r = (stage, source, host, client, tool, units) => ({ stage, source, host, client, tool, units });
  const both = (stage, source, host, units) => [
    r(stage, source, host, "all", "all", units), r(stage, source, host, "all", "live", units),
  ];
  return [
    ...both("discovery", "mcp", "claude", 120), ...both("opened", "mcp", "claude", 64),
    r("opened", "mcp", "claude", "all", "voice", 40), r("opened", "mcp", "claude", "all", "transcribe", 30),
    ...both("started", "mcp", "claude", 6), ...both("finished", "mcp", "claude", 6),
    ...both("discovery", "mcp", "chatgpt", 80), ...both("opened", "mcp", "chatgpt", 31),
    r("opened", "mcp", "chatgpt", "all", "voice", 31),
    ...both("discovery", "mcp", "codex", 9), ...both("opened", "mcp", "codex", 2),
    ...both("opened", "card", "claude", 41), ...both("started", "card", "claude", 35),
    ...both("finished", "card", "claude", 29),
    ...both("export", "card", "claude", 11), r("opened", "card", "claude", "all", "voice", 25),
    r("started", "card", "claude", "all", "voice", 22), r("finished", "card", "claude", "all", "voice", 20),
    r("export", "card", "claude", "all", "voice", 6),
    ...both("opened", "card", "chatgpt", 22), ...both("started", "card", "chatgpt", 18),
    ...both("finished", "card", "chatgpt", 14),
    ...both("export", "card", "chatgpt", 3),
    ...both("discovery", "web", "web", 900), ...both("opened", "web", "web", 310),
    ...both("started", "web", "web", 240), ...both("finished", "web", "web", 190), ...both("export", "web", "web", 70),
    ...both("repeat_base", "web", "web", 140), ...both("repeat", "web", "web", 35),
    ...both("opened", "cli", "cli", 18), ...both("started", "cli", "cli", 18), ...both("finished", "cli", "cli", 16),
    ...both("repeat_base", "cli", "cli", 18), ...both("repeat", "cli", "cli", 9),
    ...both("opened", "cli", "claude", 12), ...both("started", "cli", "claude", 12), ...both("finished", "cli", "claude", 11),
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
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else opts.files.push(a);
  }
  if (!["host", "tool", "client"].includes(opts.by)) throw Error("--by takes host, tool or client");
  if (opts.source !== undefined && !SOURCES.includes(opts.source)) throw Error("--source takes " + SOURCES.join(", "));
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts.query && !opts.demo && !opts.files.length) return console.log(USAGE);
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

if (isMain(import.meta)) {
  guardArgs("report:funnel", USAGE);
  main(process.argv.slice(2)).catch(err => {
    console.error(err.message);
    console.error(USAGE);
    process.exitCode = 1;
  });
}
