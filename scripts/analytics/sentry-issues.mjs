// Turn the sentry-issues export (npm run telemetry:pull -- sentry-issues) into shared findings:
// Sentry issues that are new or spiking in the current window against the baseline before it.
//
//   npm run analytics:sentry -- dist/telemetry/sentry-issues.json [--findings-out f] [--fail-on high] [--json]
//
// The export holds error event counts per issue, level, release and fixed tags; never titles,
// messages, culprits or stack frames. Findings keep labels and counts only. See docs/telemetry.md.
import { pathToFileURL } from "node:url";
import { countChange, makeFinding, readerCli, label, toolPath, MIN_COUNT } from "./edge-findings.mjs";

// Tags the Worker sets on the Sentry events it builds (src/worker/observability.js): td_error
// events from the website and cards, and its own server errors (runtime, route). Each is a fixed
// telemetry label or a number. A tag names its finding's cohort under the COHORT_KEYS name.
// `destination` is set only on the Worker's delivery-failure warning (posthog), so a PostHog
// outage is told apart from a Worker route failure (fault-signatures.mjs).
export const SENTRY_TAGS = ["runtime", "tool", "surface", "stage", "err_code", "host_app", "backend", "destination",
  "browser", "major", "platform", "os_major", "device_class", "model_id", "err_name", "status", "route", "client", "app_build"];
const COHORT_NAME = { model_id: "model" };
// A version of 0 means the user agent named none (a chat app's webview), so it names no cohort.
const VERSIONS = new Set(["major", "os_major"]);
// Error names are fixed class names (TypeError); a cohort label is lower case.
const tagLabel = (key, v) => typeof v !== "string" || (VERSIONS.has(key) && !/^[1-9]\d{0,3}$/.test(v)) ? null
  : label(key === "err_name" && /^[A-Za-z]{1,40}$/.test(v) ? v.toLowerCase() : v);
export const SENTRY_COLUMNS = ["period", "issue_id", "level", "release", ...SENTRY_TAGS, "events"];
// A tag value names the issue's cohort when it covers this share of the issue's current events.
export const DOMINANT = 0.9;
// A spike must also at least multiply the baseline rate by this much.
export const SPIKE_RATIO = 1.5;
// Severity cut-offs on the lower bound of the rise, in events per day.
export const HIGH_PER_DAY = 25;
export const MEDIUM_PER_DAY = 5;
const LEVEL_RANK = { debug: 0, info: 1, warning: 2, error: 3, fatal: 4 };
const NOT_A_RELEASE = new Set(["local"]);

export function sentrySeverity({ lower, isNew, level }) {
  let s = lower >= HIGH_PER_DAY || (isNew && lower >= MEDIUM_PER_DAY) ? "high"
    : lower >= MEDIUM_PER_DAY || isNew ? "medium" : "low";
  if (s === "high" && (LEVEL_RANK[level] ?? 3) < LEVEL_RANK.error) s = "medium";
  return s;
}

function dominant(rows, key, total) {
  const by = new Map();
  for (const r of rows) {
    const v = tagLabel(key, r[key]);
    if (v) by.set(v, (by.get(v) ?? 0) + r.events);
  }
  for (const [v, n] of by) if (n >= DOMINANT * total) return v;
  return null;
}

// read(readPulled(file)) → { findings, summary, window, baseline_window }
export function sentryFindings({ rows, skipped = 0, window, days, baseline_days }) {
  const issues = new Map();
  let currentEvents = 0, baselineEvents = 0;
  for (const raw of rows) {
    const id = typeof raw.issue_id === "string" && /^\d{1,20}$/.test(raw.issue_id) ? raw.issue_id : null;
    const events = typeof raw.events === "number" || /^\d+$/.test(raw.events) ? Number(raw.events) : NaN;
    if (!id || !Number.isSafeInteger(events) || events < 0 || !["current", "baseline"].includes(raw.period)) { skipped++; continue; }
    const issue = issues.get(id) ?? { id, c: 0, b: 0, rows: [], level: null };
    if (raw.period === "current") {
      issue.c += events; currentEvents += events;
      issue.rows.push({ ...raw, events });
      if ((LEVEL_RANK[raw.level] ?? -1) > (LEVEL_RANK[issue.level] ?? -1)) issue.level = raw.level;
    } else { issue.b += events; baselineEvents += events; }
    issues.set(id, issue);
  }
  const ctx = { window, out: [], ids: new Set(), invalid: 0 };
  const hasBaseline = baselineEvents > 0;
  for (const issue of issues.values()) {
    // Silence alone is inconclusive. Require an active stream, a complete week and a
    // significant drop to zero for this issue. Even one recurrence rules out "gone".
    if (!issue.c && issue.b && currentEvents && !skipped && days >= 7 && baseline_days >= 7 &&
        window.baseline_to === window.from) {
      const change = countChange(0, days, issue.b, baseline_days);
      if (change.upper < 0) makeFinding(ctx, { id: "sentry-issue-" + issue.id, source: "sentry",
        metric: "sentry.issue_events_per_day", cohort: {}, n: 0, ...change, direction: "gone", severity: "low" });
    }
    if (issue.c < MIN_COUNT) continue;
    const cohort = {};
    for (const k of ["release", ...SENTRY_TAGS]) {
      const v = dominant(issue.rows, k, issue.c);
      if (v && !(k === "release" && NOT_A_RELEASE.has(v))) cohort[COHORT_NAME[k] ?? k] = v;
    }
    const isNew = issue.b === 0;
    const ch = countChange(issue.c, days, issue.b, baseline_days);
    const common = { id: "sentry-issue-" + issue.id, source: "sentry", cohort, n: issue.c,
      metric: isNew ? "sentry.new_issue_events_per_day" : "sentry.issue_events_per_day",
      repro: { url_path: toolPath(cohort.tool), host_app: cohort.host_app } };
    if (!hasBaseline) {
      // Nothing in the baseline window at all: a comparison would call everything new.
      makeFinding(ctx, { ...common, current: ch.current, baseline: null, direction: "new",
        severity: ch.current >= 10 ? "medium" : "low" });
    } else if (ch.lower > 0 && ch.current >= SPIKE_RATIO * ch.baseline) {
      makeFinding(ctx, { ...common, ...ch, direction: "regressed", severity: sentrySeverity({ lower: ch.lower, isNew, level: issue.level }) });
    } else if (isNew) {
      makeFinding(ctx, { ...common, ...ch, direction: "new", severity: "low" });
    }
  }
  return {
    findings: ctx.out,
    window: { from: window.from, to: window.to },
    baseline_window: { from: window.baseline_from, to: window.baseline_to },
    summary: { window: `${window.from} to ${window.to}`, issues: [...issues.values()].filter(i => i.c > 0).length, current_events: currentEvents,
      baseline_events: baselineEvents, rows_skipped: skipped, findings: ctx.out.length, invalid: ctx.invalid },
  };
}

const USAGE = "Usage: npm run analytics:sentry -- <sentry-issues.json> [--findings-out file] [--fail-on high|medium|low] [--json]";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = readerCli(process.argv.slice(2), { usage: USAGE, read: sentryFindings });
}
