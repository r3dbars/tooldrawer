// Week-over-week diagnostics for the agent report: errors, model loads and panel handshakes.
// The bounded row export leaves out td_error, td_model_load, td_panel and td_control (see
// export.mjs), so this module prints one separate aggregate HogQL query over the same windows
// and test-traffic exclusions, then reads the saved response offline. The query returns fixed
// labels and counts only: never a message, visit ID, run ID or free text. td_control is not
// selected; td_run_started rows are counted as the denominator for errors per run.
import { readFile } from "node:fs/promises";
import { guardArgs, isMain } from "../args.mjs";
import { exportScope, connectorRows, loadJoin, loadLabelSql, LOAD_LABELS } from "./export.mjs";
import { quantile, lowerBound } from "./regressions.mjs";
import { TOOL_IDS } from "./journeys.mjs";
import { eventSchema } from "../../src/worker/event-schema.js";
import { validateFinding, VERSION } from "../loop/contracts.mjs";
import { LOCAL_EVENT_LABELS } from "../../src/worker/local-events.js";
import { DELIVERY_FAILURE_KINDS } from "../../src/worker/observability.js";
import { SIGNATURES, numeratorOf, denominatorOf, concentratedCohort, causeStage } from "./fault-signatures.mjs";
import { countChange } from "./edge-findings.mjs";

// td_run_interrupted, td_capability, tooldrawer_local_run (the local package's run row) and
// td_delivery_failures (the Worker's failed sends) feed the fault signatures
// (scripts/analytics/fault-signatures.mjs); the seven rates below do not read them.
export const EVENTS = ["td_error", "td_model_load", "td_panel", "td_run_started", "td_run_hidden", "td_run_closed", "td_run_interrupted", "td_capability",
  "tooldrawer_local_run", "td_delivery_failures"];
// Grouping labels, in query order. `model_id` is the model family on load and error events
// (`model` is a detailed-only speech setting). `stage` is the run stage field; an error's stage
// is its action. All are basic-tier fields except `release`, which the collector adds.
// A local run's action is ok or failed, its client the agent and its platform from `os`. A
// delivery summary's action is the destination that failed (sentry, posthog or both) and its
// err_code the first failure class (http_5xx, timeout, fetch_failed, http_4xx, redirect_blocked).
// model_rev, model_variant and runtime come from the event or, for errors and the stages of a
// load sent before its file was known, from the load's td_model_load events (loadJoin). `major`
// is the browser's major version and `os_major` the system's; 0 (unknown) reads as none.
export const LABELS = ["event", "action", "tool", "stage", "err_code", "err_name", "model_id", "backend", "fallback",
  "compact", "host_app", "browser", "platform", "device_class", "app_build", "release",
  "fallback_reason", "cpu_reason", "gpu_vendor", "surface", "client", ...LOAD_LABELS, "os_major", "major"];
export const COLUMNS = [...LABELS, "events", "visits"];
export const MAX_ROWS = 50000;
const DEFAULTS = { minRuns: 30, minCount: 3, minVisits: 3, confidence: 0.95, maxRates: 300, maxFlags: 50 };

const { options, actions } = eventSchema;
const set = list => new Set(list);
// Values each label may take. Anything else becomes "other"; a missing value is "none".
const ALLOWED = {
  tool: new Set(["home", ...TOOL_IDS, ...LOCAL_EVENT_LABELS.tool]),
  stage: set(options.stage), err_code: set(options.err_code), err_name: set(options.err_name),
  model_id: set(options.model_id), backend: set(options.backend), fallback: set(["true", "false"]),
  compact: set(options.compact), host_app: set(options.host_app), browser: set(options.browser),
  platform: set(options.platform), device_class: set(options.device_class),
  app_build: /^[a-f0-9]{12}$/, release: /^[a-f0-9]{7,40}$/,
  fallback_reason: set(options.fallback_reason), cpu_reason: set(options.cpu_reason), gpu_vendor: set(options.gpu_vendor),
  surface: new Set([...options.surface, ...LOCAL_EVENT_LABELS.surface]), client: new Set([...options.client, ...LOCAL_EVENT_LABELS.agent]),
  model_rev: set(options.model_rev), model_variant: set(options.model_variant), runtime: set(options.runtime),
  os_major: /^[1-9]\d?$/, major: /^[1-9]\d{0,3}$/,
};
const VERSIONS = new Set(["os_major", "major"]);
const OWN_ACTIONS = { tooldrawer_local_run: ["ok", "failed"], td_delivery_failures: ["posthog", "sentry", "both"] };
const ACTIONS = Object.fromEntries(EVENTS.map(e => [e, set(OWN_ACTIONS[e] ?? actions[e.slice(3)])]));

// ---- Query ----

const LABEL_SQL = "^[A-Za-z0-9_.-]{1,40}$";
const prop = key => LOAD_LABELS.includes(key) ? loadLabelSql(key) : "properties.`" + key + "`";
const asLabel = key => "multiIf(" + prop(key) + " IS NULL, 'none', match(toString(" + prop(key) + "), '" + LABEL_SQL + "'), toString(" +
  prop(key) + "), 'other')";
// Delivery failure counts of one destination or class, as a number (0 when unset).
const failures = (dest, kinds) => "(" + dest.flatMap(d => kinds.map(k => "coalesce(toFloat(" + prop(d + "_" + k) + "), 0)")).join(" + ") + ")";
const BOTH = ["sentry", "posthog"];
// Labels that some events carry under another property or as a count.
const OVERRIDE = {
  action: [
    ["tooldrawer_local_run", "if(toString(" + prop("ok") + ") = 'true', 'ok', 'failed')"],
    ["td_delivery_failures", "multiIf(" + failures(["sentry"], DELIVERY_FAILURE_KINDS) + " > 0 AND " + failures(["posthog"], DELIVERY_FAILURE_KINDS) +
      " > 0, 'both', " + failures(["sentry"], DELIVERY_FAILURE_KINDS) + " > 0, 'sentry', " + failures(["posthog"], DELIVERY_FAILURE_KINDS) + " > 0, 'posthog', 'none')"],
  ],
  err_code: [["td_delivery_failures", "multiIf(" + failures(BOTH, ["5xx"]) + " > 0, 'http_5xx', " + failures(BOTH, ["timeout"]) + " > 0, 'timeout', " +
    failures(BOTH, ["transport"]) + " > 0, 'fetch_failed', " + failures(BOTH, ["4xx"]) + " > 0, 'http_4xx', " + failures(BOTH, ["3xx"]) +
    " > 0, 'redirect_blocked', 'unknown')"]],
  platform: [["tooldrawer_local_run", "multiIf(toString(" + prop("os") + ") = 'darwin', 'mac', toString(" + prop("os") +
    ") = 'win32', 'windows', toString(" + prop("os") + ") = 'linux', 'linux', 'other')"]],
  client: [["tooldrawer_local_run", asLabel("agent")]],
};
const labelSql = key => {
  const base = key === "fallback"
    ? "multiIf(toString(" + prop(key) + ") = 'true', 'true', toString(" + prop(key) + ") = 'false', 'false', 'none')"
    : asLabel(key);
  const own = OVERRIDE[key];
  return (own ? "multiIf(" + own.map(([event, sql]) => "event = '" + event + "', " + sql).join(", ") + ", " + base + ")" : base) +
    " AS `" + key + "`";
};

export function diagnosticsQuery(previous = false) {
  return [
    "SELECT event,",
    LABELS.slice(1).map(key => "  " + labelSql(key)).join(",\n") + ",",
    "  count() AS events, count(DISTINCT distinct_id) AS visits",
    "FROM events",
    ...loadJoin(previous),
    "WHERE event IN (" + EVENTS.map(name => "'" + name + "'").join(", ") + ")",
    ...exportScope(previous).map(clause => "  AND " + clause),
    "GROUP BY " + LABELS.map(key => "`" + key + "`").join(", "),
    "ORDER BY events DESC LIMIT " + (MAX_ROWS + 1),
  ].join("\n");
}

// ---- Reading a saved response ----

const COUNT_RE = /^\d+$/;
const count = v => typeof v === "number" ? (Number.isInteger(v) && v >= 0 ? v : null)
  : typeof v === "string" && COUNT_RE.test(v) ? Number(v) : null;

function labelValue(key, v) {
  if (typeof v === "number" && VERSIONS.has(key)) v = String(v);
  if (v == null || v === "" || v === "none" || v === "(null)" || (v === "0" && VERSIONS.has(key))) return "none";
  if (typeof v === "boolean" && key === "fallback") return String(v);
  if (typeof v !== "string") return "other";
  const allowed = ALLOWED[key];
  return (allowed instanceof RegExp ? allowed.test(v) : allowed.has(v)) ? v : "other";
}

// Accepts the query API shape ({columns, results}), row objects, or the connector's
// pipe-separated text with the column header. A paged or over-limit response stops the reader.
export function diagnosticRows(input) {
  if (input?.hasMore || input?.next) throw Error("Expected a complete diagnostics response");
  let data = typeof input === "string" ? input : Array.isArray(input) ? input : input?.results;
  if (typeof data === "string") data = connectorRows(data, COLUMNS);
  if (!Array.isArray(data) || data.length > MAX_ROWS) throw Error("Expected a complete, bounded diagnostics response");
  const cols = Array.isArray(input?.columns) ? input.columns : null;
  const rows = [];
  let dropped = 0;
  for (let row of data) {
    if (Array.isArray(row)) {
      if (!cols || row.length !== cols.length) throw Error("Incomplete diagnostics row");
      row = Object.fromEntries(cols.map((c, i) => [c, row[i]]));
    }
    const events = count(row?.events), visits = count(row?.visits);
    if (!row || !ACTIONS[row.event]?.has(row.action) || events === null || visits === null || visits > events) {
      dropped++;
      continue;
    }
    const out = { event: row.event, action: row.action };
    for (const key of LABELS.slice(2)) out[key] = labelValue(key, row[key]);
    out.events = events;
    out.visits = visits;
    rows.push(out);
  }
  return { rows, dropped };
}

// ---- Rates per cohort ----

// Cohort dimensions use the shared finding keys (scripts/loop/contracts.mjs COHORT_KEYS).
const DIM = { tool: "tool", host_app: "host_app", browser: "browser", platform: "platform",
  device_class: "device_class", backend: "backend", model_id: "model", app_build: "app_build", release: "release",
  model_rev: "model_rev", model_variant: "model_variant", runtime: "runtime", os_major: "os_major", major: "major" };
// A version only means something next to what it versions, so its cohort names both. A chat
// app's webview on iPhone reports no browser version (major 0), so there os_major is the slice.
const PAIRED = { os_major: "platform", major: "browser" };
const WHERE = ["host_app", "browser", "platform", "device_class", "app_build", "release", "os_major", "major"];
// Which pinned file, weight variant and library a load ran: every stage of the load carries them.
const MODEL = LOAD_LABELS;
// compact on a ready load: the original file served because the compact one could not.
const COMPACT_FELL_BACK = new Set(["download", "hash", "decode", "size", "memory", "patch_stalled"]);
const isCompactReady = r => r.event === "td_model_load" && r.action === "ready" && (r.compact === "used" || COMPACT_FELL_BACK.has(r.compact));
const MODEL_STAGES = new Set(actions.error.filter(s => s.startsWith("model_")));
const isLoadStart = r => r.event === "td_model_load" && r.action === "start";
// A GPU failure flagged `fallback` may still finish on CPU, so it is not counted as an error.
const isError = r => r.event === "td_error" && r.fallback !== "true";

// Each metric is a share of `den` rows that are `num` rows, per cohort. `split` adds a label
// from the numerator to the cohort; `dims` are the cohort dimensions the denominator carries.
export const METRICS = [
  { metric: "error_rate", kind: "per_run", num: isError,
    den: r => r.event === "td_run_started", dims: ["tool", ...WHERE] },
  { metric: "model_load_failure_rate", kind: "share", num: r => r.event === "td_model_load" && r.action === "failed",
    den: isLoadStart, dims: ["tool", "model_id", "backend", ...MODEL, ...WHERE] },
  { metric: "model_load_failure_rate", kind: "share", split: "stage", num: r => isError(r) && MODEL_STAGES.has(r.action),
    den: isLoadStart, dims: ["model_id", ...MODEL] },
  // Fallback events report the backend they moved to, so they are not sliced by backend.
  { metric: "gpu_fallback_rate", kind: "share", num: r => r.event === "td_model_load" && r.action === "fallback",
    den: r => isLoadStart(r) && r.backend === "webgpu", dims: ["tool", "model_id", ...MODEL, ...WHERE] },
  // Ready loads with a compact file to try that had to serve the original instead.
  { metric: "compact_fallback_rate", kind: "share", num: r => isCompactReady(r) && r.compact !== "used",
    den: isCompactReady, dims: ["tool", "model_id", "backend", "model_rev", "runtime", ...WHERE] },
  { metric: "handshake_failure_rate", kind: "share",
    num: r => r.event === "td_panel" && (r.action === "handshake_failed" || r.action === "handshake_timeout"),
    den: r => r.event === "td_panel" && r.action === "handshake_start", dims: ["tool", ...WHERE] },
  // Each run sends each mark at most once, so these are shares of runs started.
  { metric: "run_hidden_rate", kind: "share", num: r => r.event === "td_run_hidden",
    den: r => r.event === "td_run_started", dims: ["tool", ...WHERE] },
  { metric: "run_closed_rate", kind: "share", num: r => r.event === "td_run_closed",
    den: r => r.event === "td_run_started", dims: ["tool", ...WHERE] },
];

const cohortKey = (metric, cohort) => metric + "|" + Object.entries(cohort).map(([k, v]) => k + "=" + v).join(",");

function tally(rows) {
  const cells = new Map();
  const cell = (metric, kind, cohort, split) => {
    const key = cohortKey(metric, cohort);
    let c = cells.get(key);
    if (!c) cells.set(key, c = { metric, kind, cohort, split: !!split, k: 0, n: 0, visits: 0, codes: new Map() });
    return c;
  };
  const totals = {};
  for (const r of rows) {
    totals[r.event] = (totals[r.event] || 0) + r.events;
    for (const m of METRICS) {
      const isNum = m.num(r), isDen = m.den(r);
      if (!isNum && !isDen) continue;
      const cohorts = [{}];
      for (const d of m.dims) if (r[d] !== "none")
        cohorts.push({ ...(PAIRED[d] && r[PAIRED[d]] !== "none" && { [DIM[PAIRED[d]]]: r[PAIRED[d]] }), [DIM[d]]: r[d] });
      // A split metric names the numerator's label; its denominator counts towards every value.
      const splits = !m.split ? [null] : isNum ? [r.action] : null;
      for (const base of cohorts) {
        if (isDen) {
          if (m.split) for (const s of MODEL_STAGES) cell(m.metric, m.kind, { [m.split]: s, ...base }, true).n += r.events;
          else cell(m.metric, m.kind, base).n += r.events;
        }
        if (!isNum) continue;
        for (const s of splits) {
          const c = cell(m.metric, m.kind, s ? { [m.split]: s, ...base } : base, s);
          c.k += r.events;
          // Distinct visits do not add across rows, so this is an upper bound.
          c.visits += r.visits;
          if (r.err_code !== "none") c.codes.set(r.err_code, (c.codes.get(r.err_code) || 0) + r.events);
        }
      }
    }
  }
  return { cells, totals };
}

const round = x => Math.round(x * 10000) / 10000;
const rate = (k, n) => n ? round(k / n) : null;
const top = m => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 3).map(([value, count]) => ({ value, count }));

// One-sided lower bound on (current - baseline). Shares reuse the Newcombe interval of the
// regression screen. Errors per run can exceed one, so they use a normal bound on two Poisson rates.
function bound(kind, k1, n1, k0, n0, z) {
  if (kind === "share") return lowerBound(Math.min(k1, n1), n1, Math.min(k0, n0), n0, z);
  return k1 / n1 - k0 / n0 - z * Math.sqrt(Math.max(k1, 1) / (n1 * n1) + Math.max(k0, 1) / (n0 * n0));
}

// f only restates g: same metric and counts, and g's cohort is a strict subset of f's.
function narrower(f, g) {
  const fk = Object.keys(f.cohort), gk = Object.keys(g.cohort);
  return f.metric === g.metric && ("stage" in f.cohort) === ("stage" in g.cohort) && gk.length < fk.length && gk.every(k => f.cohort[k] === g.cohort[k]) &&
    f.current.count === g.current.count && f.current.of === g.current.of &&
    f.baseline.count === g.baseline.count && f.baseline.of === g.baseline.of;
}

const NAMES = { error_rate: "Errors per run started", model_load_failure_rate: "Model load failures",
  gpu_fallback_rate: "GPU to CPU fallbacks", handshake_failure_rate: "Panel handshake failures",
  run_hidden_rate: "Runs hidden before they finished", run_closed_rate: "Runs closed before they finished",
  compact_fallback_rate: "Compact model files that fell back to the original" };
function advice(f) {
  const who = Object.entries(f.cohort).map(([k, v]) => k + " " + v).join(", ") || "all traffic";
  const steps = [`${NAMES[f.metric]} rose for ${who}, from ${f.baseline.rate} to ${f.current.rate}.`];
  if (f.top_codes.length) steps.push(`Start with error code ${f.top_codes[0].value}.`);
  steps.push("Find the matching flow with `npm run qa -- --list`, reproduce it with synthetic input on that cohort and compare the releases in each window before naming a cause.");
  return steps.join(" ");
}

/**
 * Compare two windows of the diagnostics aggregate. Rates are computed per cohort (all traffic and
 * each value of one dimension). A cohort is compared only when both windows have at least minRuns
 * in the denominator and the moving side has at least minCount events. The confidence level is
 * split across every comparison in both directions (Bonferroni). A rise seen in fewer than
 * minVisits visits goes to the watch list.
 */
export function diagnosticsSummary(current, baseline, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const now = diagnosticRows(current);
  const before = baseline ? diagnosticRows(baseline) : null;
  const a = tally(now.rows);
  const b = before ? tally(before.rows) : null;

  const rates = [];
  const pairs = [];
  for (const [key, c] of a.cells) {
    const p = b?.cells.get(key);
    if (c.n < o.minRuns && c.k < o.minCount) continue;
    // A stage that failed in neither window says nothing.
    if (c.split && !c.k && !p?.k) continue;
    const row = { metric: c.metric, cohort: c.cohort,
      current: { count: c.k, of: c.n, rate: rate(c.k, c.n) },
      baseline: p ? { count: p.k, of: p.n, rate: rate(p.k, p.n) } : null };
    rates.push(row);
    if (p && c.n >= o.minRuns && p.n >= o.minRuns) pairs.push([c, p]);
  }
  const tests = pairs.length * 2;
  const z = tests ? quantile(1 - (1 - o.confidence) / tests) : 0;
  const flags = [], watch = [];
  for (const [c, p] of pairs) {
    const r1 = c.k / c.n, r0 = p.k / p.n;
    const rise = r1 > r0;
    if (rise ? c.k < o.minCount : p.k < o.minCount) continue;
    if (r1 === r0) continue;
    // Screening interval for the change, one bound per side at the corrected level.
    const lower = bound(c.kind, c.k, c.n, p.k, p.n, z);
    const upper = -bound(p.kind, p.k, p.n, c.k, c.n, z);
    const f = {
      metric: c.metric, cohort: c.cohort, direction: rise ? "regressed" : "improved",
      current: { count: c.k, of: c.n, rate: round(r1) }, baseline: { count: p.k, of: p.n, rate: round(r0) },
      change: round(r1 - r0), lower: round(lower), upper: round(upper),
      visits_at_most: rise ? c.visits : p.visits,
      top_codes: top(c.codes),
    };
    const significant = rise ? lower > 0 : upper < 0;
    if (!significant) { f.reason = "within_noise"; watch.push(f); continue; }
    if (rise && c.visits < o.minVisits) { f.reason = "few_visits"; watch.push(f); continue; }
    const gap = Math.abs(rise ? lower : upper);
    f.severity = !rise ? "low" : gap >= 0.05 || (r0 > 0 && r1 / r0 >= 3 && gap >= 0.01) ? "high" : gap >= 0.01 ? "medium" : "low";
    if (rise) f.advice = advice(f);
    flags.push(f);
  }
  const kept = flags.filter(f => !flags.some(g => g !== f && narrower(f, g)));
  const causes = before ? screenCauses(now.rows, before.rows, pairs.length * 2, o) : { causes: [], compared: 0, tests: 0 };
  const order = (x, y) => (y.direction === "regressed") - (x.direction === "regressed") ||
    Math.abs(y.direction === "regressed" ? y.lower : y.upper) - Math.abs(x.direction === "regressed" ? x.lower : x.upper);
  rates.sort((x, y) => x.metric < y.metric ? -1 : x.metric > y.metric ? 1 : y.current.of - x.current.of);

  return {
    coverage: { rows: now.rows.length, dropped: now.dropped, events: a.totals,
      baseline_rows: before?.rows.length ?? null, baseline_dropped: before?.dropped ?? null, baseline_events: b?.totals ?? null },
    overall: rates.filter(r => !Object.keys(r.cohort).length),
    top_errors: topErrors(now.rows, before?.rows),
    compact: breakdown(now.rows, before?.rows, r => r.event === "td_model_load" && r.compact !== "none", r => r.action + ":" + r.compact),
    flags: kept.sort(order).slice(0, o.maxFlags),
    causes: causes.causes,
    same_as_broader: flags.length - kept.length,
    watch: watch.sort(order),
    rates: rates.slice(0, o.maxRates),
    rates_truncated: Math.max(0, rates.length - o.maxRates),
    compared: pairs.length,
    method: { ...o, tests, cause_tests: causes.tests, note: "Counts are events. Visits do not add across groups, so visits_at_most is an upper bound. Errors flagged as a GPU fallback are left out of error and failure rates. Screening estimates assume independent events; reproduce before attributing a cause." },
  };
}

// Each diagnostics window is seven complete days (exportScope in export.mjs).
const WINDOW_DAYS = 7;
const SPIKE_RATIO = 1.5;

/**
 * Name the fault behind a rise. Every posthog signature in fault-signatures.mjs is tested like a
 * flag: both windows need minRuns in its denominator and the current one minCount of its events,
 * the bound is the same Newcombe share interval, and the correction covers every flag test plus
 * two per signature, so a cause is held to a stricter level than a flag. A signature with no
 * denominator (delivery summaries) is a count per window, judged like a Sentry issue: the 99%
 * Poisson bound of the rise above zero and at least 1.5 times the baseline. The cohort is each
 * dimension where one value holds 90% of the fault's events but less than 90% of its denominator.
 */
function screenCauses(rowsNow, rowsBefore, flagTests, o) {
  const plan = [];
  for (const sig of SIGNATURES) {
    if (!sig.posthog) continue;
    const num = numeratorOf(sig), den = denominatorOf(sig);
    const pick = (rows, test) => rows.filter(test);
    const side = rows => {
      const numRows = pick(rows, num), denRows = den ? pick(rows, den) : null;
      const total = list => list.reduce((n, r) => n + r.events, 0);
      return { numRows, denRows, k: total(numRows), n: denRows ? total(denRows) : null,
        visits: numRows.reduce((n, r) => n + r.visits, 0) };
    };
    const a = side(rowsNow), b = side(rowsBefore);
    if (den ? a.n >= o.minRuns && b.n >= o.minRuns : a.k > 0 || b.k > 0) plan.push({ sig, a, b });
  }
  const tests = flagTests + plan.filter(p => denominatorOf(p.sig)).length * 2;
  const z = tests ? quantile(1 - (1 - o.confidence) / tests) : 0;
  const causes = [];
  for (const { sig, a, b } of plan) {
    // Delivery summaries all come from the Worker (one distinct_id), so a count has no visits to check.
    if (a.k < o.minCount || (denominatorOf(sig) && a.visits < o.minVisits)) continue;
    let lower, severity, current, baseline;
    if (denominatorOf(sig)) {
      const r1 = a.k / a.n, r0 = b.k / b.n;
      lower = bound("share", a.k, a.n, b.k, b.n, z);
      if (!(r1 > r0) || !(lower > 0)) continue;
      severity = lower >= 0.05 || (r0 > 0 && r1 / r0 >= 3 && lower >= 0.01) ? "high" : lower >= 0.01 ? "medium" : "low";
      current = { count: a.k, of: a.n, rate: round(r1) };
      baseline = { count: b.k, of: b.n, rate: round(r0) };
    } else {
      const ch = countChange(a.k, WINDOW_DAYS, b.k, WINDOW_DAYS);
      if (!(ch.lower > 0) || ch.current < SPIKE_RATIO * ch.baseline) continue;
      lower = ch.lower;
      severity = ch.lower >= 25 ? "high" : ch.lower >= 5 ? "medium" : "low";
      current = { count: a.k, of: null, rate: round(ch.current) };
      baseline = { count: b.k, of: null, rate: round(ch.baseline) };
    }
    const codes = new Map();
    for (const r of a.numRows) if (r.err_code !== "none") codes.set(r.err_code, (codes.get(r.err_code) || 0) + r.events);
    const err_code = top(codes)[0]?.value;
    causes.push({
      // Without a denominator there is nothing to concentrate against: the Worker's summaries carry no device labels.
      fault: sig.fault, stage: causeStage(sig, a.numRows), cohort: a.denRows ? concentratedCohort(a.numRows, a.denRows) : {},
      source: "posthog", metric: "fault." + sig.fault, current, baseline, lower: round(lower), severity,
      visits_at_most: a.visits, ...(err_code && { err_code }),
      evidence: [{ source: "posthog", id: "diag.fault." + sig.fault, metric: "fault." + sig.fault }],
    });
  }
  causes.sort((x, y) => y.lower - x.lower || (x.fault < y.fault ? -1 : 1));
  return { causes, compared: plan.length, tests };
}

function breakdown(rows, baseRows, keep, keyOf) {
  const m = new Map();
  const add = (list, side) => {
    for (const r of list ?? []) if (keep(r)) {
      const k = keyOf(r);
      const e = m.get(k) ?? m.set(k, { current: 0, baseline: baseRows ? 0 : null }).get(k);
      e[side] += r.events;
    }
  };
  add(rows, "current");
  add(baseRows, "baseline");
  return [...m].map(([key, v]) => ({ key, ...v })).sort((x, y) => y.current - x.current || (x.key < y.key ? -1 : 1)).slice(0, 20);
}

const topErrors = (rows, baseRows) => breakdown(rows, baseRows, r => r.event === "td_error",
  r => [r.action, r.err_code, r.err_name].join(":")).slice(0, 10).map(({ key, ...v }) => {
  const [stage, err_code, err_name] = key.split(":");
  return { stage, err_code, err_name, ...v };
});

// Turn flagged changes into shared finding records (scripts/loop/contracts.mjs). The query
// carries no dates, so the caller names the current window.
export function diagnosticFindings(summary, window) {
  const causes = (summary.causes ?? []).map(c => validateFinding({
    v: VERSION, id: ("diag.fault." + c.fault).slice(0, 64), fault: c.fault, source: "diagnostics",
    metric: c.metric, cohort: { ...c.cohort, stage: c.stage, ...(c.err_code && { err_code: c.err_code }) },
    current: c.current.rate, baseline: c.baseline.rate, lower: c.lower, upper: null, n: c.current.of ?? c.current.count,
    severity: c.severity, direction: "regressed", window: { from: window.from, to: window.to },
    ...(c.cohort.host_app && { repro: { host_app: c.cohort.host_app } }),
  }));
  return [...causes, ...summary.flags.filter(f => f.direction === "regressed" ||
    (f.direction === "improved" && summary.coverage?.dropped === 0 && summary.coverage.baseline_dropped === 0)).map(f => validateFinding({
    v: VERSION, source: "diagnostics",
    id: ("diag." + f.metric + Object.entries(f.cohort).map(([k, v]) => "." + k + ":" + v).join("")).slice(0, 64).toLowerCase(),
    metric: f.metric, cohort: f.cohort, current: f.current.rate, baseline: f.baseline.rate,
    lower: f.lower, upper: f.upper, n: f.current.of, severity: f.severity, direction: f.direction,
    window: { from: window.from, to: window.to },
    ...(f.cohort.host_app && { repro: { host_app: f.cohort.host_app } }),
  }))];
}

// ---- Demo ----

// Synthetic aggregate rows with fictional builds: the baseline is calm, the current window has
// more model-fetch failures on one browser.
export function example() {
  const row = (event, action, extra, events, visits = Math.max(1, Math.ceil(events / 3))) =>
    ({ ...Object.fromEntries(LABELS.map(k => [k, "none"])), event, action, tool: "voice", model_id: "kokoro",
      browser: "chrome", platform: "mac", device_class: "computer", host_app: "browser",
      app_build: "aaaaaaaaaaaa", release: "deadbeef", ...extra, events, visits });
  const week = (fails) => [
    row("td_run_started", "script", {}, 400),
    row("td_run_started", "script", { browser: "safari", platform: "ios", device_class: "iphone" }, 200),
    row("td_model_load", "start", { backend: "webgpu" }, 300),
    row("td_model_load", "start", { backend: "wasm", browser: "safari", platform: "ios", device_class: "iphone" }, 200),
    row("td_model_load", "fallback", { backend: "wasm", fallback: "true" }, 6),
    row("td_model_load", "failed", { backend: "wasm", browser: "safari", platform: "ios", device_class: "iphone", err_code: "fetch_failed", err_name: "TypeError" }, fails),
    row("td_error", "model_fetch", { backend: "wasm", browser: "safari", platform: "ios", device_class: "iphone", err_code: "fetch_failed", err_name: "TypeError" }, fails),
    row("td_model_load", "ready", { backend: "webgpu", compact: "used" }, 280),
    row("td_panel", "handshake_start", { host_app: "claude_web" }, 120),
    row("td_panel", "handshake_ok", { host_app: "claude_web" }, 118),
    row("td_panel", "handshake_timeout", { host_app: "claude_web" }, 2),
  ];
  return { current: week(30), baseline: week(2) };
}

if (isMain(import.meta)) {
  const usage = "Usage: npm run --silent analytics:diagnostics -- --query [--baseline] | --demo | current.json [baseline.json]";
  guardArgs("analytics:diagnostics", usage);
  const args = process.argv.slice(2);
  const read = async file => JSON.parse(await readFile(file, "utf8"));
  try {
    if (args[0] === "--query") {
      if (args.length > 2 || args.length === 2 && args[1] !== "--baseline") throw Error();
      console.log(diagnosticsQuery(args[1] === "--baseline"));
    } else if (args[0] === "--demo" && args.length === 1) {
      const { current, baseline } = example();
      console.log(JSON.stringify({ source: "synthetic", ...diagnosticsSummary(current, baseline) }, null, 2));
    } else {
      if (!args.length || args.length > 2 || args.some(a => a.startsWith("--"))) throw Error();
      const result = diagnosticsSummary(await read(args[0]), args[1] ? await read(args[1]) : undefined);
      console.log(JSON.stringify({ source: "export", ...result }, null, 2));
    }
  } catch (e) {
    console.error((e?.message ? e.message + "\n" : "") + usage);
    process.exitCode = 1;
  }
}
