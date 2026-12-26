// Report website outcomes from search and AI chat referrals. Offline only.
// node scripts/analytics/search-outcomes.mjs --query [--until YYYY-MM-DD] [--tool voice]
// node scripts/analytics/search-outcomes.mjs --report counts.json [--pages pages.json]
// node scripts/analytics/search-outcomes.mjs --pages pages.json
// Print 28 days of aggregate HogQL ending before --until (UTC, default yesterday).
// Read its saved counts and/or a Search Console page-only Web API response.
import { readFileSync } from "node:fs";
import { isMain, readArgs, refuse } from "../args.mjs";
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { savedRows } from "./export.mjs";
import { sqlStringList } from "./tool-labels.mjs";
import { websiteApps } from "../../src/website.js";
import { SEARCH_PATHS } from "../../src/search-paths.js";
import { eventSchema } from "../../src/worker/event-schema.js";

const day = 86400000;
const date = ms => new Date(ms).toISOString().slice(0, 10);
const devices = eventSchema.options.device_class;
const tools = Object.keys(websiteApps);
const deviceErrors = [
  "wasm_memory", "out_of_memory", "wasm_unsupported", "simd_unsupported", "threads_unsupported",
  "webgpu_oom", "webgpu_no_adapter", "webgpu_device_lost", "webgpu_unavailable", "webgl_unavailable",
];
const dimensions = ["since_day", "until_day", "tool_scope", "channel", "device"];
const counts = ["entries", "started", "results", "input_results", "failures", "device_failures",
  "empty", "cancelled", "closed", "interrupted", "unresolved", "banded", "returned_7d", "return_results", "possible_abandonment"];
const columns = [...dimensions, ...counts];

function windowStart(until) {
  if (typeof until !== "string") throw Error("Expected an ISO date.");
  const end = Date.parse(until);
  if (!/^20\d\d-\d\d-\d\d$/.test(until) || !Number.isFinite(end) || date(end) !== until ||
      end + day > Date.now()) throw Error("Allow a full day after the UTC window.");
  return end - 28 * day;
}

// The existing random visit and run keys stay inside the query. Collapse attempts
// before counting visits so a retry can recover without erasing the earlier failure.
export function searchQuery({ until = date(Date.now() - day), tool = "all" } = {}) {
  const start = windowStart(until);
  if (tool !== "all" && !tools.includes(tool)) throw Error("Unknown public tool.");
  const end = Date.parse(until) / 1000;
  const scope = stop => `properties.surface = 'web' AND distinct_id != '' AND properties.release != ''
        AND ${ADOPTION_SQL}
        AND toUnixTimestamp(timestamp) BETWEEN ${start / 1000} AND ${stop - 1}`;
  const success = "a.ending IN ('ready', 'step_complete')";
  const failure = "a.ending IN ('failed', 'blocked', 'timeout')";
  const observed = "a.first_seen >= e.entered AND a.start_time < e.entered + 86400";
  const matched = "a.ends = 1 AND a.finish_time < e.entered + 86400 AND a.finish_seq > a.start_seq AND a.finish_view = a.start_view";
  const metrics = {
    started: "a.starts = 1",
    results: `${matched} AND ${success}`,
    input_results: `${matched} AND ${success} AND a.input_kind IN ('file', 'script', 'mic', 'paste', 'prefill')`,
    failures: `${matched} AND ${failure}`,
    device_failures: `${matched} AND ${failure} AND a.device_error = 1`,
    empty: `${matched} AND a.ending = 'empty'`,
    cancelled: `${matched} AND a.ending = 'cancelled'`,
    closed: "a.ends = 0 AND a.close_time > 0 AND a.close_time < e.entered + 86400",
    interrupted: "a.ends = 0 AND a.interrupt_time > 0 AND a.interrupt_time < e.entered + 86400",
    unresolved: `a.starts = 1 AND (a.ends = 0 OR NOT (${matched}))`,
  };
  const entryMetrics = {
    banded: "e.band IN ('first', 'same_day', 'week', 'month', 'later')",
    returned_7d: "e.band IN ('same_day', 'week')",
  };
  const flags = [
    ...Object.entries(metrics).map(([name, condition]) => `max(if(${observed} AND ${condition}, 1, 0)) AS had_${name}`),
    ...Object.entries(entryMetrics).map(([name, condition]) => `max(if(${condition}, 1, 0)) AS had_${name}`),
  ];
  const totals = Object.keys({ ...metrics, ...entryMetrics }).map(name => `sum(had_${name}) AS ${name}`);
  totals.push("sum(if(had_returned_7d = 1 AND had_results = 1, 1, 0)) AS return_results");
  totals.push("sum(if(had_results = 0 AND (had_cancelled = 1 OR had_closed = 1), 1, 0)) AS possible_abandonment");
  return `SELECT '${date(start)}' AS since_day, '${until}' AS until_day, '${tool}' AS tool_scope,
  channel, device, count() AS entries, ${totals.join(",\n  ")}
FROM (
  SELECT e.ref AS channel, e.device_band AS device, e.visit_key AS visit_key,
    ${flags.join(",\n    ")}
  FROM (
    SELECT distinct_id AS visit_key, min(toUnixTimestamp(timestamp)) AS entered,
      max(toString(properties.ref_cat)) AS ref,
      max(if(properties.device_class IN ${sqlStringList(devices)}, toString(properties.device_class), 'other')) AS device_band,
      max(if(ifNull(toString(properties.basic), 'false') = 'false', ifNull(toString(properties.return_band), ''), '')) AS band
    FROM events
    WHERE ${scope(end)}
      AND event = 'td_page_viewed' AND properties.ref_cat IS NOT NULL
    GROUP BY distinct_id
    HAVING count() = 1 AND max(if(properties.via IS NULL AND properties.ref_cat IN ('search', 'ai_chat'), 1, 0)) = 1
  ) AS e
  LEFT JOIN (
    SELECT distinct_id AS run_visit,
      sum(if(event = 'td_run_started', 1, 0)) AS starts,
      sum(if(event = 'td_run_finished', 1, 0)) AS ends,
      min(toUnixTimestamp(timestamp)) AS first_seen,
      max(if(event = 'td_run_started', toUnixTimestamp(timestamp), 0)) AS start_time,
      max(if(event = 'td_run_finished', toUnixTimestamp(timestamp), 0)) AS finish_time,
      max(if(event = 'td_run_started', toString(properties.action), '')) AS input_kind,
      max(if(event = 'td_run_finished', toString(properties.action), '')) AS ending,
      max(if(event = 'td_run_started', toString(properties.view_id), '')) AS start_view,
      max(if(event = 'td_run_finished', toString(properties.view_id), '')) AS finish_view,
      max(if(event = 'td_run_started', toFloat(properties.seq), 0)) AS start_seq,
      max(if(event = 'td_run_finished', toFloat(properties.seq), 0)) AS finish_seq,
      max(if(event = 'td_run_finished' AND properties.err_code IN ${sqlStringList(deviceErrors)}, 1, 0)) AS device_error,
      max(if(event = 'td_run_closed', toUnixTimestamp(timestamp), 0)) AS close_time,
      max(if(event = 'td_run_interrupted', toUnixTimestamp(timestamp), 0)) AS interrupt_time
    FROM events
    WHERE ${scope(end + 86400)}
      AND event IN ('td_run_started', 'td_run_finished', 'td_run_closed', 'td_run_interrupted')
      AND properties.run IS NOT NULL AND properties.run != '' AND properties.tool IN ${sqlStringList(tool === "all" ? tools : [tool])}
    GROUP BY distinct_id, properties.run, properties.tool
    HAVING starts = 1 AND start_seq > 0 AND start_view != ''
  ) AS a ON e.visit_key = a.run_visit
  GROUP BY e.visit_key, e.ref, e.device_band
)
GROUP BY channel, device
ORDER BY channel, device`;
}

const ratio = (n, d) => d ? n / d : null;
function check(ok) {
  if (!ok) throw Error("Invalid aggregate. Check the projection, window and counts.");
}
function number(n) {
  if (typeof n === "string" && /^(0|[1-9]\d*)$/.test(n)) n = Number(n);
  check(Number.isSafeInteger(n) && n >= 0);
  return n;
}
function rates(c) {
  return { ...c, result_per_entry: ratio(c.results, c.entries),
    device_failure_per_start: ratio(c.device_failures, c.started),
    possible_abandonment_per_start: ratio(c.possible_abandonment, c.started),
    result_per_return: ratio(c.return_results, c.returned_7d),
    return_per_banded: ratio(c.returned_7d, c.banded) };
}

export function searchReport(input) {
  const rows = savedRows(input, columns);
  const groups = new Map();
  let window;
  for (const row of rows) {
    check(row && Object.keys(row).length === columns.length && columns.every(k => Object.hasOwn(row, k)));
    const { since_day, until_day, tool_scope, channel, device } = row;
    check(typeof until_day === "string" && date(windowStart(until_day)) === since_day);
    check(tool_scope === "all" || tools.includes(tool_scope));
    window ??= { since_day, until_day, tool_scope };
    check(window.until_day === until_day && window.tool_scope === tool_scope);
    check(["search", "ai_chat"].includes(channel) && devices.includes(device));
    const c = Object.fromEntries(counts.map(k => [k, number(row[k])]));
    check(c.entries > 0 && c.entries >= c.started && c.entries >= c.banded && c.banded >= c.returned_7d &&
      c.returned_7d >= c.return_results && c.results >= c.return_results &&
      c.started >= c.results && c.results >= c.input_results && c.started >= c.failures &&
      c.failures >= c.device_failures && c.started >= c.cancelled && c.started >= c.empty && c.started >= c.unresolved &&
      c.started - c.results >= c.possible_abandonment && c.possible_abandonment <= c.cancelled + c.closed &&
      c.unresolved >= c.closed && c.unresolved >= c.interrupted);
    if (!groups.has(channel)) groups.set(channel, { by_device: {}, total: Object.fromEntries(counts.map(k => [k, 0])) });
    const group = groups.get(channel);
    check(!Object.hasOwn(group.by_device, device));
    group.by_device[device] = rates(c);
    for (const k of counts) group.total[k] = number(group.total[k] + c[k]);
  }
  for (const group of groups.values()) group.total = rates(group.total);
  return { traffic: "unattributed", window: window ?? null, channels: Object.fromEntries(groups) };
}

// Only exact canonical public pages. Do not normalize a URL with a query,
// fragment, credentials, unknown path or an audit mark into a public page.
const pages = new Map(["/", "/install", ...tools.map(t => "/" + t),
  ...Object.entries(SEARCH_PATHS).filter(([, [tool]]) => tools.includes(tool)).map(([path]) => path)]
  .map(path => ["https://tooldrawer.app" + path, path.slice(1) || "home"]));

export function searchConsole(input) {
  check(input?.responseAggregationType === "byPage" && Array.isArray(input.rows));
  const results = new Map();
  let skipped = 0;
  for (const row of input.rows) {
    check(Array.isArray(row?.keys) && row.keys.length === 1 && typeof row.keys[0] === "string");
    const page = pages.get(row.keys[0]);
    if (!page) { skipped++; continue; }
    const clicks = number(row.clicks), impressions = number(row.impressions);
    check(clicks <= impressions && !results.has(page));
    results.set(page, { page, clicks, impressions, ctr: ratio(clicks, impressions) });
  }
  return { traffic: "unfiltered_search_console", skipped, pages: [...results.values()] };
}

if (isMain(import.meta)) {
  const args = readArgs(null, import.meta, { query: { type: "boolean" }, until: { type: "string" },
    tool: { type: "string" }, report: { type: "string" }, pages: { type: "string" } });
  const read = path => readFileSync(path, "utf8");
  if (args.query ? args.report || args.pages : args.until || args.tool || !(args.report || args.pages))
    refuse("Choose query generation or saved aggregates.", import.meta);
  try {
    if (args.query) console.log(searchQuery(args));
    else console.log(JSON.stringify({
      outcomes: args.report ? searchReport(read(args.report)) : undefined,
      visibility: args.pages ? searchConsole(JSON.parse(read(args.pages))) : undefined,
    }, null, 2));
  } catch {
    refuse("Could not read the requested window, public tool or saved aggregate.", import.meta);
  }
}
