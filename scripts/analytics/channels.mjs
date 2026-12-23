// Which channel brings people and agents who actually run a tool.
// Per website entry channel (`via` listing label, else referrer category) and
// per client for MCP sessions, chat cards and the local package: visits or
// sessions, tool opens, runs started, runs finished and exports, for the last
// seven complete UTC days and the seven before. Test traffic is excluded with
// the one shared filter (scripts/posthog-scope.mjs).
//
// Aggregates only: the query returns fixed labels and distinct counts, never
// an ID, and the reader drops any row whose labels are not fixed labels.
//
//   npm run --silent report:channels                     run it, or print the HogQL without a PostHog key
//   npm run --silent report:channels -- --query          print the HogQL
//   npm run --silent report:channels -- <saved.json>     read a saved response
//   npm run --silent report:channels -- --demo           synthetic example
//   options: [--by channel|via|ref_cat] [--source web|card|mcp|cli] [--tools] [--json]
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { REF_CATS, VIA_LABELS } from "../../src/telemetry/vocab.js";
import { websiteApps } from "../../src/website.js";

export const PROJECT_ID = 817129;
export const COLUMNS = ["win", "source", "via", "ref_cat", "client", "tool", "stage", "units"];
export const WINDOWS = ["current", "prior"];
export const SOURCES = ["web", "card", "mcp", "cli"];
export const STAGES = ["visit", "tool_open", "run_started", "run_finished", "export"];
export const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const MAX_ROWS = 50000;
// The tools the website leads with. The report always breaks runs out for these.
export const WEBSITE_TOOLS = Object.freeze(Object.keys(websiteApps));
// A visit with no first page view in the window (it began earlier, or came
// from a build before these fields) has no entry labels.
const NO_VIA = "none", NO_REF = "unknown";
const VIA_KEYS = new Set([...VIA_LABELS, NO_VIA]);
const REF_KEYS = new Set([...REF_CATS, NO_REF, "none"]);

const USAGE = `Usage: npm run --silent report:channels [-- --query]
       npm run --silent report:channels -- <saved-response.json> [--by channel|via|ref_cat] [--source web|card|mcp|cli] [--tools] [--json]
       npm run --silent report:channels -- --demo [--tools]`;

// ---- Query ----

const label = expr => `if(match(toString(${expr}), '^[a-z0-9][a-z0-9_-]{0,39}$'), toString(${expr}), 'other')`;
const list = values => "(" + values.map(v => `'${v}'`).join(", ") + ")";
const WINDOW = "timestamp >= toStartOfDay(now()) - INTERVAL 14 DAY AND timestamp < toStartOfDay(now())";

export function channelsQuery() {
  // Each event maps to zero or more stages, with one unit: the random visit
  // for the website and cards, the MCP session for server events, the event
  // itself for a local run. A website visit takes its labels from its first
  // page view that carries them, so each visit has exactly one (via, ref_cat).
  return `SELECT ev.win AS win, ev.source AS source,
       if(ev.source = 'web', if(en.entry_via IN ${list(VIA_LABELS)}, en.entry_via, '${NO_VIA}'), '${NO_VIA}') AS via,
       if(ev.source = 'web', if(en.entry_ref IN ${list(REF_CATS)}, en.entry_ref, '${NO_REF}'), 'none') AS ref_cat,
       ev.client AS client, ev.tool_key AS tool, ev.stage AS stage, count(DISTINCT ev.unit) AS units
FROM (
  SELECT win, source, client, unit, arrayJoin(stages) AS stage, arrayJoin(if(stage = 'visit', ['all'], [tool, 'all'])) AS tool_key
  FROM (
    SELECT
      if(timestamp >= toStartOfDay(now()) - INTERVAL 7 DAY, 'current', 'prior') AS win,
      multiIf(event LIKE '$mcp_%', 'mcp', event = 'tooldrawer_local_run', 'cli',
              properties.surface = 'panel', 'card', 'web') AS source,
      multiIf(source = 'web', 'all',
              source = 'card', ${label("properties.host_app")},
              source = 'mcp', ${label("properties.$mcp_client_name")},
              ${label("properties.agent")}) AS client,
      ${label("properties.tool")} AS tool,
      multiIf(source = 'mcp', toString(properties.$mcp_session_id),
              source = 'cli', toString(uuid),
              toString(distinct_id)) AS unit,
      multiIf(
        event = '$mcp_tool_call', multiIf(properties.outcome_category = 'panel', ['visit', 'tool_open'],
                                          properties.outcome_category = 'ok', ['visit', 'tool_open', 'run_started', 'run_finished'],
                                          ['visit']),
        event LIKE '$mcp_%', ['visit'],
        event = 'tooldrawer_local_run', if(toString(properties.ok) = 'true',
          ['visit', 'tool_open', 'run_started', 'run_finished'], ['visit', 'tool_open', 'run_started']),
        event = 'td_tool_opened', ['visit', 'tool_open'],
        event = 'td_run_started', ['visit', 'run_started'],
        event = 'td_run_finished', if(properties.action IN ('ready', 'step_complete'), ['visit', 'run_finished'], ['visit']),
        event = 'td_export', if(properties.action IN ('browser_started', 'host_confirmed'), ['visit', 'export'], ['visit']),
        ['visit']) AS stages
    FROM events
    WHERE ${WINDOW}
      AND ${ADOPTION_SQL}
      AND event IN ('$mcp_initialize', '$mcp_tools_list', '$mcp_tool_call', 'td_page_viewed', 'td_tool_opened',
                    'td_run_started', 'td_run_finished', 'td_export', 'tooldrawer_local_run')
  )
) AS ev
LEFT JOIN (
  SELECT toString(distinct_id) AS entry_unit,
         argMin(toString(properties.via), timestamp) AS entry_via,
         argMin(toString(properties.ref_cat), timestamp) AS entry_ref
  FROM events
  WHERE ${WINDOW}
    AND ${ADOPTION_SQL}
    AND event = 'td_page_viewed' AND properties.surface = 'web' AND properties.ref_cat IS NOT NULL
  GROUP BY entry_unit
) AS en ON ev.unit = en.entry_unit
GROUP BY win, source, via, ref_cat, client, tool, stage
ORDER BY win, source, via, ref_cat, client, tool, stage
LIMIT ${MAX_ROWS}`;
}

// ---- Reading a saved response ----

// Accepts the query API shape ({columns, results}), an array of row objects or
// arrays, or the connector's pipe-separated text with the column header.
export function channelRows(input) {
  let data = input;
  if (typeof data === "string") {
    const text = data.trim();
    if (text.startsWith("{") || text.startsWith("[")) data = JSON.parse(text);
    else return accept(pipeRows(text));
  }
  if (data && !Array.isArray(data)) {
    if (data.hasMore || data.has_more || data.next) throw Error("The response has another page. Narrow the window.");
    const cols = data.columns || COLUMNS;
    data = (data.results || data.rows || []).map(r => (Array.isArray(r) ? Object.fromEntries(cols.map((c, i) => [c, r[i]])) : r));
  } else if (Array.isArray(data)) {
    data = data.map(r => (Array.isArray(r) ? Object.fromEntries(COLUMNS.map((c, i) => [c, r[i]])) : r));
  } else throw Error("Unrecognized response");
  return accept(data);
}

function pipeRows(text) {
  const lines = text.split(/\r?\n/);
  const header = lines.findIndex(l => l.trim() === COLUMNS.join("|"));
  if (header < 0) throw Error("Missing the column header " + COLUMNS.join("|"));
  return lines.slice(header + 1).filter(l => l.trim()).map(l => {
    const cells = l.trim().split("|");
    if (cells.length !== COLUMNS.length) throw Error("Incomplete row");
    return Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]]));
  });
}

// Keep a row only when every label is fixed and the count is a whole number.
function accept(raw) {
  if (raw.length >= MAX_ROWS) throw Error(`${raw.length} rows reached the ${MAX_ROWS} limit. Narrow the window.`);
  const rows = [];
  let rejected = 0;
  for (const r of raw) {
    const row = { win: r.win, source: r.source, via: r.via, ref_cat: r.ref_cat, client: r.client, tool: r.tool,
      stage: r.stage, units: Number(r.units) };
    const ok = WINDOWS.includes(row.win) && SOURCES.includes(row.source) && STAGES.includes(row.stage) &&
      VIA_KEYS.has(row.via) && REF_KEYS.has(row.ref_cat) && LABEL.test(String(row.client)) && LABEL.test(String(row.tool)) &&
      Number.isSafeInteger(row.units) && row.units >= 0;
    if (ok) rows.push(row);
    else rejected++;
  }
  return { rows, rejected };
}

// ---- Summaries ----

// A website visit has exactly one (via, ref_cat), so visits add up across
// those two keys within one window, source, client, tool and stage. Other
// sources have one client per unit (a session, a card or a run), so they add
// up across nothing: each client is its own row.
function channelKey(r, by) {
  if (r.source !== "web") return r.client;
  if (by === "via") return "via " + r.via;
  if (by === "ref_cat") return "ref " + r.ref_cat;
  return r.via !== NO_VIA ? "via " + r.via : "ref " + r.ref_cat;
}

const pct = (a, b) => (b > 0 ? Math.round((100 * a) / b) : null);

export function summarize(rows, { by = "channel", source, tools = false } = {}) {
  if (!["channel", "via", "ref_cat"].includes(by)) throw Error("--by takes channel, via or ref_cat");
  const groups = new Map();
  for (const r of rows) {
    if (source && r.source !== source) continue;
    if (!tools && r.tool !== "all") continue;
    if (tools && (r.tool === "all" || r.stage === "visit")) continue;
    const channel = channelKey(r, by);
    const key = [r.source, channel, tools ? r.tool : "all"].join("\u0000");
    if (!groups.has(key)) {
      const g = { source: r.source, channel, ...(tools && { tool: r.tool }) };
      for (const w of WINDOWS) g[w] = Object.fromEntries(STAGES.map(s => [s, 0]));
      groups.set(key, g);
    }
    groups.get(key)[r.win][r.stage] += r.units;
  }
  const out = [...groups.values()].map(g => ({ ...g, finished_pct: pct(g.current.run_finished, g.current.visit) }));
  return out.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) ||
    (tools ? toolRank(a.tool) - toolRank(b.tool) : 0) ||
    b.current.run_finished - a.current.run_finished || b.current.visit - a.current.visit ||
    a.channel.localeCompare(b.channel));
}

const toolRank = t => (WEBSITE_TOOLS.includes(t) ? WEBSITE_TOOLS.indexOf(t) : WEBSITE_TOOLS.length);

// Runs for the website's seven tools by channel, with a row for each tool even
// when it had no runs, so a silent tool shows as zero, not as missing.
export function websiteToolRuns(rows, opts = {}) {
  const summary = summarize(rows, { ...opts, source: "web", tools: true });
  const channels = [...new Set(summarize(rows, { ...opts, source: "web" }).map(r => r.channel))];
  const have = new Set(summary.map(r => r.channel + "\u0000" + r.tool));
  for (const channel of channels) for (const tool of WEBSITE_TOOLS) {
    if (have.has(channel + "\u0000" + tool)) continue;
    const g = { source: "web", channel, tool, finished_pct: null };
    for (const w of WINDOWS) g[w] = Object.fromEntries(STAGES.map(s => [s, 0]));
    summary.push(g);
  }
  return summary.filter(r => WEBSITE_TOOLS.includes(r.tool))
    .sort((a, b) => channels.indexOf(a.channel) - channels.indexOf(b.channel) || toolRank(a.tool) - toolRank(b.tool));
}

const UNIT = { web: "website visits", card: "chat card visits", mcp: "MCP sessions", cli: "local runs" };
const HEAD = { visit: "visits", tool_open: "tool_opens", run_started: "run_started", run_finished: "run_finished", export: "export" };

export function render(summary, { tools = false, stages = STAGES } = {}) {
  const cols = ["source", "channel", ...(tools ? ["tool"] : []), ...stages.map(s => HEAD[s]), ...(tools ? [] : ["finished_pct"])];
  const cell = (r, c) => {
    const stage = Object.keys(HEAD).find(s => HEAD[s] === c);
    if (stage) return `${r.current[stage]} / ${r.prior[stage]}`;
    return r[c] === null || r[c] === undefined ? "-" : String(r[c]);
  };
  const widths = cols.map(c => Math.max(c.length, ...summary.map(r => cell(r, c).length)));
  const line = vals => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(cols), line(widths.map(w => "-".repeat(w))), ...summary.map(r => line(cols.map(c => cell(r, c))))].join("\n");
}

export function report(rows, { by = "channel", source, rejected = 0 } = {}) {
  const out = ["Counts are last 7 complete UTC days / the 7 days before. Test traffic is excluded.", ""];
  out.push(render(summarize(rows, { by, source })));
  if (!source || source === "web") {
    out.push("", `Website runs for the ${WEBSITE_TOOLS.length} website tools (${WEBSITE_TOOLS.join(", ")}):`, "");
    out.push(render(websiteToolRuns(rows, { by }), { tools: true, stages: ["tool_open", "run_started", "run_finished", "export"] }));
  }
  out.push("", "Units: " + SOURCES.map(s => `${s} = ${UNIT[s]}`).join(", ") + ". Never add sources together.");
  out.push("finished_pct = runs finished / visits, last 7 days. MCP rows count server-side results only; a card run is under card.");
  out.push("'ref unknown' = a website visit whose first page view carried no entry labels (it began before the window or the release).");
  if (rejected) out.push(`Dropped ${rejected} rows with an unknown window, source, stage or a non-label value.`);
  return out.join("\n");
}

// ---- Synthetic example ----

export function demoRows() {
  const rows = [];
  const add = (win, source, via, ref_cat, client, counts, perTool = {}) => {
    STAGES.forEach((stage, i) => { if (counts[i] != null) rows.push({ win, source, via, ref_cat, client, tool: "all", stage, units: counts[i] }); });
    for (const [tool, c] of Object.entries(perTool))
      STAGES.slice(1).forEach((stage, i) => { if (c[i] != null) rows.push({ win, source, via, ref_cat, client, tool, stage, units: c[i] }); });
  };
  for (const [win, k] of [["current", 1], ["prior", 0.6]]) {
    const n = v => Math.round(v * k);
    add(win, "web", "glama", "mcp_dir", "all", [n(40), n(22), n(15), n(11), n(5)],
      { voice: [n(10), n(7), n(5), n(3)], transcribe: [n(8), n(5), n(4), n(1)], cutout: [n(4), n(3), n(2), n(1)] });
    add(win, "web", "none", "search", "all", [n(300), n(120), n(80), n(61), n(30)],
      { voice: [n(50), n(35), n(28), n(14)], transcribe: [n(30), n(20), n(15), n(8)], cutout: [n(20), n(14), n(11), n(6)],
        "clean-audio": [n(10), n(6), n(4), n(1)], upscale: [n(8), n(4), n(2), n(1)], youtube: [n(6), n(1), n(1), 0] });
    add(win, "web", "none", "ai_chat", "all", [n(60), n(30), n(22), n(18), n(9)], { voice: [n(18), n(14), n(12), n(6)], youtube: [n(9), n(7), n(5), n(2)] });
    add(win, "web", "none", "direct", "all", [n(500), n(150), n(90), n(70), n(31)],
      { voice: [n(70), n(45), n(36), n(17)], transcribe: [n(40), n(25), n(19), n(9)], cutout: [n(30), n(15), n(11), n(5)] });
    add(win, "web", "awesome_mcp", "github", "all", [n(25), n(14), n(9), n(7), n(2)], { transcribe: [n(9), n(6), n(5), n(2)] });
    add(win, "card", "none", "none", "claude_web", [n(41), n(41), n(35), n(29), n(11)]);
    add(win, "card", "none", "none", "chatgpt_web", [n(22), n(22), n(17), n(14), n(3)]);
    add(win, "mcp", "none", "none", "claude-code", [n(120), n(64), n(6), n(6), null]);
    add(win, "mcp", "none", "none", "chatgpt", [n(80), n(31), 0, 0, null]);
    add(win, "cli", "none", "none", "terminal", [n(18), n(18), n(18), n(16), null]);
    add(win, "cli", "none", "none", "codex", [n(12), n(12), n(12), n(11), null]);
  }
  return rows;
}

// ---- CLI ----

export function parseArgs(argv) {
  const opts = { files: [], by: "channel" };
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
    else if (a === "--tools") opts.tools = true;
    else if (a === "--by") opts.by = value();
    else if (a === "--source") opts.source = value();
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else opts.files.push(a);
  }
  if (!["channel", "via", "ref_cat"].includes(opts.by)) throw Error("--by takes channel, via or ref_cat");
  if (opts.source !== undefined && !SOURCES.includes(opts.source)) throw Error("--source takes " + SOURCES.join(", "));
  return opts;
}

const QUERY_NOTE = `-- Run read-only in PostHog project ${PROJECT_ID}. Save the full response in ignored dist/telemetry/channels.json,
-- then: npm run --silent report:channels -- dist/telemetry/channels.json`;

// Live mode needs a PostHog personal key (POSTHOG_PERSONAL_API_KEY, or the
// macOS Keychain item telemetry:pull uses). Without one, print the query.
async function live(deps) {
  const { posthogKey, hogql, PullError } = await import("../telemetry-pull.mjs");
  let key;
  try {
    key = posthogKey({ env: deps.env ?? process.env, platform: deps.platform, exec: deps.exec });
  } catch (err) {
    if (err instanceof PullError && err.code === 2) return null;
    throw err;
  }
  const { client, HOST, PROJECT } = await import("../posthog-publish.mjs");
  const env = deps.env ?? process.env;
  const api = client(key, { fetch: deps.fetch ?? globalThis.fetch, host: env.POSTHOG_HOST || HOST, project: env.POSTHOG_PROJECT_ID || PROJECT });
  return hogql(api, channelsQuery());
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const log = deps.log ?? console.log;
  const opts = parseArgs(argv);
  if (opts.help) { log(USAGE); return 0; }
  if (opts.query) { log(QUERY_NOTE); log(channelsQuery()); return 0; }
  let input;
  if (opts.demo) input = { rows: demoRows(), rejected: 0 };
  else if (opts.files.length) input = channelRows(await readFile(opts.files[0], "utf8"));
  else {
    const res = await live(deps);
    if (!res) {
      log("-- No PostHog key (POSTHOG_PERSONAL_API_KEY or the Keychain item posthog-personal-api-key). The query it would run:");
      log(QUERY_NOTE);
      log(channelsQuery());
      return 0;
    }
    input = channelRows(res);
  }
  const { rows, rejected } = input;
  if (opts.json) {
    log(JSON.stringify({ by: opts.by, rejected, channels: summarize(rows, opts),
      website_tools: websiteToolRuns(rows, opts) }, null, 2));
    return 0;
  }
  if (opts.demo) log("Synthetic example, not real traffic.\n");
  log(opts.tools ? render(summarize(rows, { ...opts, tools: true }), { tools: true }) : report(rows, { ...opts, rejected }));
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(code => { process.exitCode = code; }, err => {
    console.error(err.message);
    console.error(USAGE);
    process.exitCode = 1;
  });
}
