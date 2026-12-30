// The one definition of test traffic. Every PostHog query, chart and offline report that
// counts real use builds its exclusions from here; tests/test-traffic-scope.test.mjs fails
// if a script writes its own copy.
//
// Test traffic is:
//   - local builds (release 'local'): development and audit probes
//   - any event carrying audit_release (the audit mark a QA run or probe adds)
//   - browsers marked with ?td_debug=1 (debug: true)
//   - QA_WINDOWS: signed-in QA that reached production before audit marks existed.
//     Applied to every tool. New QA traffic must carry the audit mark instead of a window.
//
// debug is typed Boolean in PostHog and can also arrive as text, so compare its text form.
export const NOT_DEBUG_SQL = "lower(ifNull(toString(properties.debug), '')) != 'true'";

// Signed-in ChatGPT QA reached production analytics without an audit marker. The windows
// come from the December 14, 2026 voice audit, kept in Git history, and use half-open UTC
// seconds, like scripts/analytics/voice.mjs. Historical only: do not add windows for new QA runs.
// scripts/analytics/voice-dashboard.mjs can still add a one-off window with --qa-window FROM/TO.
export const QA_WINDOWS = Object.freeze([
  ["2026-12-14T20:13:00Z", "2026-12-14T20:14:30Z", "blocked panel"],
  ["2026-12-14T20:14:30Z", "2026-12-14T20:16:55Z", "Nova recipe"],
  ["2026-12-14T20:16:55Z", "2026-12-14T20:19:10Z", "George recipe"],
  ["2026-12-14T20:48:10Z", "2026-12-14T20:51:30Z", "Nova repeat"],
  ["2026-12-14T20:24:00Z", "2026-12-14T20:25:58Z", "retry recipe"],
  ["2026-12-14T21:29:40Z", "2026-12-14T21:30:15Z", "retained panel"],
  ["2026-12-14T21:31:16Z", "2026-12-14T21:34:38Z", "before tool refresh"],
  ["2026-12-14T21:39:51Z", "2026-12-14T21:41:46Z", "Nova after refresh"],
  ["2026-12-14T21:42:16Z", "2026-12-14T21:43:47Z", "George after refresh"],
  ["2026-12-14T21:43:47Z", "2026-12-14T21:44:44Z", "Bella after refresh"],
  ["2026-12-14T21:46:43Z", "2026-12-14T21:47:33Z", "Bella fresh panel"],
  ["2026-12-14T21:49:17Z", "2026-12-14T21:50:20Z", "Bella longer opening"],
  ["2026-12-14T22:25:36Z", "2026-12-14T22:27:36Z", "Nova 04c170b"],
  ["2026-12-14T22:27:42Z", "2026-12-14T22:29:01Z", "George 04c170b"],
  ["2026-12-14T22:29:01Z", "2026-12-14T22:30:17Z", "Bella 04c170b"],
  // Added with --qa-window when the trend tiles were first saved on 2026-12-15.
  ["2026-12-14T23:38:51Z", "2026-12-14T23:41:50Z", "saved session 1"],
  ["2026-12-14T23:41:54Z", "2026-12-14T23:43:21Z", "saved session 2"],
  ["2026-12-14T23:43:24Z", "2026-12-14T23:44:06Z", "saved session 3"],
  ["2026-12-14T23:44:11Z", "2026-12-14T23:45:35Z", "saved session 4"],
  ["2026-12-15T00:29:17Z", "2026-12-15T00:33:44Z", "saved session 5"],
].map(([from, to, label]) => Object.freeze({ from, to, label })));

const unix = (s) =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(s) && new Date(Date.parse(s)).toISOString() === s.slice(0, 19) + ".000Z"
    ? Date.parse(s) / 1000
    : NaN;

// Parse FROM/TO as UTC seconds, at most one day apart.
export function qaWindow(text) {
  const [from, to, extra] = String(text).split("/");
  const span = unix(to) - unix(from);
  if (extra !== undefined || !(span > 0 && span <= 86400))
    throw Error("Expected FROM/TO as UTC seconds such as 2026-12-15T10:00:00Z, at most one day apart");
  return { from, to, label: "added" };
}

// Timestamp is never null, so this filter cannot drop events with missing properties.
export function outsideQa(windows = QA_WINDOWS) {
  const spans = windows.map(
    ({ from, to }) => `(toUnixTimestamp(timestamp) >= ${unix(from)} AND toUnixTimestamp(timestamp) < ${unix(to)})`,
  );
  return "NOT (" + spans.join(" OR ") + ")";
}

const withExtra = (qaWindows = []) => [...QA_WINDOWS, ...qaWindows.map((w) => qaWindow(w.from + "/" + w.to))];

// HogQL clause that keeps real use only. qaWindows adds one-off windows to the historical list.
export function adoptionSql({ qaWindows = [] } = {}) {
  return `properties.release != 'local' AND properties.audit_release IS NULL AND ${NOT_DEBUG_SQL} AND ${outsideQa(withExtra(qaWindows))}`;
}
export const ADOPTION_SQL = adoptionSql();

// The same exclusions as TrendsQuery property filters. Release stays first.
export function adoptionFilters({ qaWindows = [] } = {}) {
  return [
    { type: "event", key: "release", value: "local", operator: "is_not" },
    { type: "event", key: "audit_release", operator: "is_not_set" },
    { type: "hogql", key: NOT_DEBUG_SQL },
    { type: "hogql", key: outsideQa(withExtra(qaWindows)) },
  ];
}
export const ADOPTION_FILTERS = Object.freeze(adoptionFilters().map(Object.freeze));

// Why a chart is parked (kept in code, off the dashboards; scripts/posthog-publish.mjs).
export const PARKED_DETAILED = "Detailed (opt-in) events only. Restore when posthog-publish --check shows data.";
export const park = (def, reason) => ({ ...def, parked: reason });

// The same rule for rows already exported, for offline reports that read files.
// timestamp is optional: without one the QA windows cannot apply.
const QA_MS = QA_WINDOWS.map(({ from, to }) => [unix(from) * 1000, unix(to) * 1000]);
const QA_DAYS = new Set(QA_WINDOWS.flatMap(({ from, to }) => [from.slice(0, 10), to.slice(0, 10)]));
export function isTestTraffic(properties, timestamp) {
  return isTestRow(properties?.release, properties?.audit_release, properties?.debug, timestamp);
}

// The same check on separate columns, for readers that avoid building a property object.
export function isTestRow(release, auditRelease, debug, timestamp) {
  if (release === "local" || auditRelease != null) return true;
  if (debug === true || (typeof debug === "string" && debug.toLowerCase() === "true")) return true;
  // Only parse timestamps on the few days that have windows.
  if (typeof timestamp !== "string" || !QA_DAYS.has(timestamp.slice(0, 10))) return false;
  // Exported timestamps are UTC; read one without a zone as UTC, not local time.
  let iso = timestamp.replace(" ", "T");
  if (!/(?:[zZ]|[+-]\d\d:?\d\d)$/.test(iso)) iso += "Z";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return false;
  const s = Math.floor(ms / 1000) * 1000;
  for (const [lo, hi] of QA_MS) if (s >= lo && s < hi) return true;
  return false;
}

// Capture reports count each mark separately. Adoption excludes any non-null
// audit_release, even an empty string.
export const hasLocalRelease = p => p?.release === "local";
export const hasAuditRelease = p => typeof p?.audit_release === "string" && p.audit_release !== "";

// The audit cohort: synthetic QA traffic that carries the audit mark (release 'local' plus
// audit_release, as the collector stamps a probe). The improvement loop reads these rows on
// purpose (scripts/loop/audit-cohort.mjs). Every audit row is test traffic, so adoption
// readers that call isTestTraffic always drop it.
export function isAuditTraffic(properties) {
  const p = properties;
  if (!p || typeof p !== "object") return false;
  return hasLocalRelease(p) && hasAuditRelease(p);
}

// HogQL for the same cohort as isAuditTraffic(): the condition the audit-run pull selects with
// (scripts/loop/audit-cohort.mjs). Never part of an adoption query.
export const AUDIT_SQL = "properties.release = 'local' AND isNotNull(properties.audit_release) AND properties.audit_release != ''";
