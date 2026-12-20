// The audit cohort: turn what a local audit Worker captured (npm run loop:audit-traffic) into the
// export shape npm run analytics:report reads, so loop:triage builds findings from synthetic
// audit traffic with the same findings.mjs logic as field data.
//
//   node scripts/loop/audit-cohort.mjs export --qa-run <id> [--qa-run <id> ...] --out <file>
//   node scripts/loop/audit-cohort.mjs scope --qa-run <id> [--json]
//
// Only audit rows for the named runs are kept: release 'local', audit_release set, and a matching
// qa_run (isAuditTraffic in scripts/posthog-scope.mjs). The report drops test traffic by design,
// so each kept row's release becomes its audit_release (the commit the audit build ran) and the
// audit mark is removed. The output is marked {cohort: "audit", qa_runs} at the top level, lives
// under dist/ and is read only by loop:triage --cohort audit; findings from it are labelled
// traffic "audit" and never enter the field ledger.
//
// `scope` proves the exclusion: it runs the one adoption rule (isTestTraffic) over the captured
// rows and reports how many it keeps. For audit traffic that must be zero.
//
// A production run has no local capture. `npm run telemetry:pull -- audit-run --qa-run <id>` reads
// the same rows from PostHog with auditRunQuery() below and writes this same export shape through
// fromPosthog(), so loop:triage treats both sources alike.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AUDIT_SQL, isAuditTraffic, isTestTraffic } from "../posthog-scope.mjs";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { columns as EXPORT_COLUMNS, exportEvents, CURSOR_TIMESTAMP, CURSOR_UUID } from "../analytics/export.mjs";
import { MAX_EVENTS } from "../analytics/handoffs.mjs";

export const CAPTURE_ROOT = "dist/audit-traffic";
const SHA = /^[a-f0-9]{7,40}$/;

export function capturePath(run, root = CAPTURE_ROOT) {
  if (!validQaRun(run)) throw Error("Invalid QA run id");
  return join(root, run, "events.jsonl");
}

export function readCapture(file) {
  if (!existsSync(file)) throw Error("No capture at " + file + ". Run npm run loop:audit-traffic first.");
  const rows = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try { rows.push(JSON.parse(line)); } catch { rows.push(null); }
  }
  return rows;
}

// A stable uuid for rows the Worker sent without one (PostHog would assign it at ingestion).
function uuidOf(row, i) {
  const h = createHash("sha256").update(JSON.stringify([i, row.event, row.received_at, row.properties?.distinct_id])).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Sink rows → report rows. Returns { rows, stats }.
export function toExport(captured, { qaRuns }) {
  const runs = new Set(qaRuns);
  if (!runs.size || [...runs].some(r => !validQaRun(r))) throw Error("Name at least one valid QA run");
  const stats = { captured: captured.length, kept: 0, unreadable: 0, not_audit: 0, other_run: 0, no_release: 0 };
  const rows = [];
  captured.forEach((row, i) => {
    const p = row?.properties;
    if (!row || typeof row.event !== "string" || !p || typeof p !== "object") return void stats.unreadable++;
    if (!isAuditTraffic(p)) return void stats.not_audit++;
    if (!runs.has(p.qa_run)) return void stats.other_run++;
    const { audit_release: auditRelease, qa_run: _run, ...rest } = p;
    if (!SHA.test(auditRelease)) return void stats.no_release++;
    const timestamp = typeof row.timestamp === "string" ? row.timestamp : row.received_at;
    rows.push({ uuid: typeof row.uuid === "string" && row.uuid ? row.uuid : uuidOf(row, i), event: row.event, timestamp,
      distinct_id: String(p.distinct_id ?? ""), properties: { ...rest, release: auditRelease } });
    stats.kept++;
  });
  return { rows, stats };
}

export function exportRuns(qaRuns, { root = CAPTURE_ROOT } = {}) {
  const captured = qaRuns.flatMap(r => readCapture(capturePath(r, root)));
  const { rows, stats } = toExport(captured, { qaRuns });
  return { file: { cohort: "audit", qa_runs: qaRuns, stats, results: rows }, stats };
}

// ---- PostHog: one audit run, read-only ----

// The report's projection plus the two columns a capture row carries that the field export does
// not: the session id and the run id.
export const AUDIT_COLUMNS = [...EXPORT_COLUMNS, "$session_id", "qa_run"];

// HogQL: the condition for one audit run. The run id AND AUDIT_SQL (release 'local' and a non-empty
// audit_release), the same three marks toExport() checks, so no field row can match.
export function auditRunWhere(run) {
  if (!validQaRun(run)) throw Error("Invalid QA run id");
  return "properties.qa_run = '" + run + "' AND " + AUDIT_SQL;
}

const utc = ms => {
  if (!Number.isFinite(ms)) throw Error("Audit window bounds must be times");
  return "toDateTime64('" + new Date(ms).toISOString().replace("T", " ").replace("Z", "") + "', 6, 'UTC')";
};

// HogQL for one audit run inside a fixed window [from, to) in epoch ms, oldest first. Fixed bounds
// keep the count and every page on the same window.
//   after  { timestamp, uuid } of the last row already fetched (keyset paging)
//   limit  rows per page, at most MAX_EVENTS + 1
//   count  one row: the window's row count and its bounds
export function auditRunQuery(run, { from, to, after, limit = MAX_EVENTS + 1, count = false } = {}) {
  if (!validQaRun(run)) throw Error("Invalid QA run id");
  if (!(from < to)) throw Error("The audit window must end after it starts");
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENTS + 1) throw Error("Audit page size out of range");
  if (after && !(CURSOR_TIMESTAMP.test(after.timestamp ?? "") && CURSOR_UUID.test(after.uuid ?? ""))) throw Error("Invalid audit cursor");
  if (after && count) throw Error("A count covers the whole window");
  const ts = after && "toDateTime64('" + after.timestamp + "', 6)", id = after && "toUUID('" + after.uuid + "')";
  return [
    ...(count ? ["SELECT count() AS `rows`, '" + new Date(from).toISOString() + "' AS window_from, '" + new Date(to).toISOString() + "' AS window_to"] : [
      "SELECT uuid, timestamp, distinct_id, event,",
      AUDIT_COLUMNS.slice(4).map(key => "  properties.`" + key + "` AS `" + key + "`").join(",\n"),
    ]),
    "FROM events",
    "WHERE event IN (" + exportEvents().map(name => "'" + name + "'").join(", ") + ")",
    "  AND " + auditRunWhere(run),
    "  AND timestamp >= " + utc(from),
    "  AND timestamp < " + utc(to),
    ...(after ? ["  AND (timestamp > " + ts + " OR (timestamp = " + ts + " AND uuid > " + id + "))"] : []),
    ...(count ? [] : ["ORDER BY timestamp, uuid LIMIT " + limit]),
  ].join("\n");
}

// Pulled PostHog rows ({columns, results}) → the export file exportRuns() writes. Every row must be
// an audit row of this run: the query asks only for those, so any other row means the query or the
// data is wrong, and the pull refuses the whole response instead of quietly dropping it.
export function fromPosthog({ columns, results }, { qaRun }) {
  if (!validQaRun(qaRun)) throw Error("Invalid QA run id");
  if (!Array.isArray(columns) || !Array.isArray(results)) throw Error("Expected {columns, results}");
  for (const c of ["uuid", "timestamp", "event", "distinct_id", "release", "audit_release", "qa_run"])
    if (!columns.includes(c)) throw Error("The audit pull has no " + c + " column");
  const captured = results.map(r => {
    if (!Array.isArray(r) || r.length !== columns.length) return null;
    const o = {};
    columns.forEach((c, i) => { if (r[i] != null && r[i] !== "") o[c] = r[i]; });
    const { uuid, timestamp, event, distinct_id: distinctId, ...p } = o;
    return { uuid, timestamp, event, properties: { ...p, distinct_id: distinctId } };
  });
  const { rows, stats } = toExport(captured, { qaRuns: [qaRun] });
  const stray = stats.unreadable + stats.not_audit + stats.other_run;
  if (stray) throw Error(`The audit pull returned ${stray} rows that are not audit rows of ${qaRun} (${stats.not_audit} unmarked, ${stats.other_run} other runs, ${stats.unreadable} unreadable). Refusing it.`);
  return { file: { cohort: "audit", qa_runs: [qaRun], source: "posthog", stats, results: rows }, stats };
}

// The exclusion proof for one or more runs: what the adoption rule keeps of the captured rows.
export function scope(captured) {
  const out = { rows: 0, release_local: 0, audit_release: 0, qa_run: 0, adoption_kept: 0, adoption_dropped: 0, events: {} };
  for (const row of captured) {
    const p = row?.properties;
    if (!p) continue;
    out.rows++;
    out.events[row.event] = (out.events[row.event] ?? 0) + 1;
    if (isAuditTraffic(p)) { out.release_local++; out.audit_release++; }
    if (validQaRun(p.qa_run)) out.qa_run++;
    if (isTestTraffic(p, row.timestamp ?? row.received_at)) out.adoption_dropped++;
    else out.adoption_kept++;
  }
  out.dropped_share = out.rows ? out.adoption_dropped / out.rows : null;
  return out;
}

function parse(argv) {
  const o = { cmd: argv[0], runs: [], out: null, json: false, root: CAPTURE_ROOT };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--qa-run") o.runs.push(argv[++i]);
    else if (a === "--out") o.out = argv[++i];
    else if (a === "--capture") o.root = argv[++i];
    else if (a === "--json") o.json = true;
    else throw Error("Unknown argument " + a);
  }
  if (!["export", "scope"].includes(o.cmd) || !o.runs.length || (o.cmd === "export" && !o.out)) throw Error("usage");
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const o = parse(process.argv.slice(2));
    if (o.cmd === "export") {
      const { file, stats } = exportRuns(o.runs, { root: o.root });
      mkdirSync(dirname(o.out), { recursive: true });
      writeFileSync(o.out, JSON.stringify(file) + "\n");
      console.log(o.json ? JSON.stringify(stats) : `${stats.kept} audit rows from ${o.runs.join(", ")} → ${o.out} (${stats.captured} captured; dropped ${stats.not_audit} unmarked, ${stats.other_run} other runs, ${stats.no_release} without a release, ${stats.unreadable} unreadable).`);
      process.exit(stats.kept ? 0 : 1);
    }
    const s = scope(o.runs.flatMap(r => readCapture(capturePath(r, o.root))));
    if (o.json) console.log(JSON.stringify(s, null, 2));
    else console.log(`${s.rows} captured rows: release=local on ${s.release_local}, audit_release on ${s.audit_release}, qa_run on ${s.qa_run}. ` +
      `The adoption rule (isTestTraffic) drops ${s.adoption_dropped} and keeps ${s.adoption_kept} (${s.dropped_share == null ? "n/a" : (s.dropped_share * 100).toFixed(1) + "%"} dropped).`);
    process.exit(s.rows && s.adoption_kept === 0 ? 0 : 1);
  } catch (e) {
    console.error(e.message === "usage"
      ? "Usage: node scripts/loop/audit-cohort.mjs export --qa-run ID [--qa-run ID] --out FILE | scope --qa-run ID [--json]"
      : "audit-cohort: " + e.message);
    process.exit(2);
  }
}
