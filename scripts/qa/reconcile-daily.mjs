// Reconcile scheduled QA receipts against exported PostHog rows. Offline, read-only, counts only.
//
//   node scripts/qa/reconcile-daily.mjs --posthog <rows.json> [--receipt <file|dir> ...] [<file|dir> ...]
//       [--run-meta <file|dir> ...] [--max-age 24h] [--now <UTC timestamp>]
//       [--build <sha|version>] [--allow-extra-rows] [--json]
//
// Reads scheduled QA receipt files (tooldrawer_qa_* arrays from scripts/qa-matrix.mjs) and exported
// PostHog rows ({fields, rows}, {columns, results}, JSON array or JSONL). Makes no network calls and
// writes no files. Checks adoption exclusion through scripts/posthog-scope.mjs.
//
// A match confirms delivery even when the check failed or was skipped.
// Supply complete scheduled batches including their run summaries. Freshness requires a timestamp
// on each exported event and a receipt timestamp or UTC filename such as 20261224T151005Z-quick.json.
// Submission states are tracked separately so receipts without explicit submission evidence (for
// example, a manual diagnostics-off run) are not automatically blamed on vendor delivery failure,
// yet are never silently exempted:
//   - attempted: explicit metadata (sent:true, submitted:true, or submission:"attempted") confirms
//     submission was attempted. Rows absent from PostHog count as missing deliveries (`missing`).
//   - disabled: explicit metadata (sent:false, submitted:false, diagnostics:false, or
//     submission:"disabled") confirms diagnostics/reporting was off. Absent rows count under
//     `submission.disabled.suppressed` and do not fail delivery; rows that still arrive in PostHog
//     fail under `submission.disabled.unexpected_delivery`.
//   - unknown: no explicit submission metadata was provided. Rows absent from PostHog are reported
//     under `submission.unknown.unmatched` (`unmatched_unknown`), NOT `missing`, and still fail
//     reconciliation (`ok: false`) because receipts are never exempted without explicit metadata.
//
// Exit codes: 0 reconciled cleanly, 1 mismatch/missing/unmatched/duplicate/stale/adoption leak, 2 invalid input.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { guardArgs, isMain, refuse } from "../args.mjs";
import { ADOPTION_SQL, isTestTraffic } from "../posthog-scope.mjs";
import { savedRows } from "../analytics/export.mjs";
import { duration, parseTime } from "../telemetry-pull.mjs";
import { validQaRun } from "../../src/telemetry/qa-run.js";

export const DEFAULT_MAX_AGE = "24h";
const DEFAULT_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BUILD_RE = /^([a-f0-9]{40}|\d{1,4}\.\d{1,4}\.\d{1,4})$/;
const STAMP_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\b/;
const QA_EVENTS = new Set(["tooldrawer_qa_check", "tooldrawer_qa_run", "tooldrawer_qa_control"]);
const QA_STATUSES = new Set(["passed", "failed", "skipped", "blocked", "flaky"]);
const KNOWN_SUITES = new Set(["browser", "hourly", "protocol", "stdio", "quick", "repeat", "gpu", "baseline", "candidate", "followup"]);
const KNOWN_SURFACES = new Set(["cli", "stdio", "local", "hosted", "web", "panel", "both", "other", "loopback"]);
const INVALID = Symbol("invalid");

const isValidRunId = value => typeof value === "string" && (validQaRun(value) || UUID_RE.test(value));
const isValidBuild = value => typeof value === "string" && BUILD_RE.test(value);
const optStr = value => value == null || value === "" ? null : typeof value === "string" ? value : INVALID;

// Parse ISO/HogQL timestamps, "... UTC" strings, compact UTC filename stamps, or epoch ms.
export function parseTimestamp(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  if (typeof value !== "string") return NaN;
  const trimmed = value.trim();
  if (!trimmed) return NaN;
  const compact = STAMP_RE.exec(trimmed);
  if (compact) {
    const [, y, mo, d, h, mi, s] = compact;
    const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && new Date(ms).toISOString() === `${iso.slice(0, 19)}.000Z` ? ms : NaN;
  }
  const normalized = trimmed.replace(/\s+UTC$/i, "Z");
  return parseTime(normalized);
}

// Extract the UTC timestamp encoded in a receipt filename such as 20261224T151005Z-hourly.json.
export function receiptFilenameTimestamp(filePath) {
  const name = basename(String(filePath ?? ""));
  const match = STAMP_RE.exec(name);
  return match ? parseTimestamp(match[0]) : NaN;
}

// Read-only HogQL query builder for exporting the fields reconcileDaily compares. Never executed here.
export function reconcileQuery(uuids, { days = 2 } = {}) {
  if (!Array.isArray(uuids) || !uuids.length || uuids.some(id => typeof id !== "string" || !UUID_RE.test(id)))
    throw Error("Expected a non-empty list of canonical UUIDs");
  if (!Number.isInteger(days) || days < 1 || days > 30) throw Error("Expected days between 1 and 30");
  const unique = [...new Set(uuids)];
  const list = unique.map(id => `toUUID('${id}')`).join(", ");
  return [
    "SELECT toString(events.uuid) AS uuid, event, timestamp,",
    "  properties.qa_run AS qa_run, properties.qa_status AS qa_status, properties.qa_build AS qa_build,",
    "  properties.tool AS tool, properties.qa_surface AS qa_surface,",
    "  properties.release AS release, properties.audit_release AS audit_release, properties.debug AS debug,",
    `  if(${ADOPTION_SQL}, 1, 0) AS counted_as_adoption`,
    "FROM events",
    `WHERE timestamp > now() - INTERVAL ${days} DAY`,
    `  AND events.uuid IN (${list})`,
    `LIMIT ${unique.length + 1}`,
  ].join("\n");
}

function parseMaxAge(value) {
  if (value == null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) throw Error("maxAge must be a positive duration");
    return value;
  }
  return duration(String(value));
}

function extractExplicitSubmission(source) {
  if (source == null) return null;
  if (typeof source === "string") {
    if (source === "attempted" || source === "disabled") return source;
    if (source === "unknown") return null;
    throw Error("Invalid submission state");
  }
  if (typeof source !== "object") throw Error("Invalid submission metadata");
  const states = new Set();
  if (source.submission != null) {
    if (source.submission === "attempted" || source.submission === "disabled") states.add(source.submission);
    else if (source.submission !== "unknown") throw Error("Invalid submission state");
  }
  for (const key of ["sent", "submitted"]) {
    if (typeof source[key] === "boolean") states.add(source[key] ? "attempted" : "disabled");
  }
  if (source.diagnostics === false || source.disabled === true) states.add("disabled");
  if (states.size > 1) throw Error("Conflicting submission metadata");
  return states.size === 1 ? [...states][0] : null;
}

function recordSubmission(map, runId, state) {
  if (!isValidRunId(runId) || !state) return;
  const existing = map.get(runId);
  if (existing && existing !== state) throw Error("Conflicting submission metadata for QA run");
  map.set(runId, state);
}

// Parse explicit submission metadata from continuous QA run summaries (qa_runs / runs),
// arrays of run descriptors, or a Map / plain object keyed by qa_run.
export function parseSubmissionMeta(input) {
  const map = new Map();
  if (input == null) return map;
  const items = Array.isArray(input) ? input : [input];
  for (const raw of items) {
    const item = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (item == null) continue;
    if (item instanceof Map) {
      for (const [key, val] of item) recordSubmission(map, key, extractExplicitSubmission(val));
      continue;
    }
    if (typeof item !== "object") throw Error("Expected submission metadata object");
    if (Array.isArray(item)) {
      for (const entry of item) {
        if (!entry || typeof entry !== "object") throw Error("Invalid submission metadata entry");
        recordSubmission(map, entry.qa_run ?? entry.run, extractExplicitSubmission(entry));
      }
      continue;
    }
    let recognized = false;
    for (const containerKey of ["qa_runs", "runs"]) {
      const container = item[containerKey];
      if (container && typeof container === "object" && !Array.isArray(container)) {
        recognized = true;
        for (const [k, entry] of Object.entries(container)) {
          const runId = entry && typeof entry === "object" ? (entry.qa_run ?? entry.run ?? k) : k;
          recordSubmission(map, runId, extractExplicitSubmission(entry));
        }
      }
    }
    if (isValidRunId(item.qa_run ?? item.run)) {
      recognized = true;
      recordSubmission(map, item.qa_run ?? item.run, extractExplicitSubmission(item));
    }
    if (!recognized) {
      for (const [k, val] of Object.entries(item)) {
        if (isValidRunId(k)) recordSubmission(map, k, extractExplicitSubmission(val));
      }
    }
  }
  return map;
}

function collectJsonFiles(paths, kind) {
  if (!Array.isArray(paths) || !paths.length) throw Error(`Give at least one ${kind} file or directory`);
  const files = [];
  for (const target of paths) {
    const stat = statSync(target);
    if (stat.isDirectory()) {
      for (const name of readdirSync(target).filter(n => n.endsWith(".json")).sort()) files.push(join(target, name));
    } else {
      files.push(target);
    }
  }
  if (!files.length) throw Error(`No ${kind} JSON files found`);
  return files;
}

export function loadSubmissionMeta(paths) {
  if (!paths?.length) return new Map();
  const files = collectJsonFiles(paths, "run metadata");
  return parseSubmissionMeta(files.map(file => JSON.parse(readFileSync(file, "utf8"))));
}

function parseJsonOrJsonl(text) {
  const trimmed = text.trim();
  if (!trimmed) throw Error("Empty PostHog export");
  try { return JSON.parse(trimmed); } catch {
    const lines = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length || !lines.every(line => line.startsWith("{"))) throw Error("PostHog export is not valid JSON or JSONL");
    return lines.map(line => JSON.parse(line));
  }
}

// Parse exported PostHog rows from {fields, rows}, {columns, results}, JSON array, or JSONL.
export function parsePosthogExport(input) {
  const value = typeof input === "string" ? parseJsonOrJsonl(input) : input;
  const parsed = value?.uuid && value.event ? [value] : value;
  if (parsed == null || typeof parsed !== "object") throw Error("Expected exported PostHog rows");
  const checkedAt = !Array.isArray(parsed) ? parsed.checkedAt ?? parsed.checked_at ?? parsed.fetched_at ?? null : null;
  const names = !Array.isArray(parsed) ? parsed.columns ?? parsed.fields : undefined;
  const rawList = Array.isArray(parsed) ? parsed : parsed.results ?? parsed.rows ?? parsed.data;
  if (!Array.isArray(rawList)) throw Error("No rows in PostHog export");
  const hasArrayRows = rawList.some(Array.isArray);
  if (hasArrayRows && (!Array.isArray(names) || !names.length))
    throw Error("Tabular PostHog export is missing columns or fields");
  const validShape = [];
  let malformedArrays = 0;
  for (const item of rawList) {
    if (Array.isArray(item) && item.length !== names.length) malformedArrays++;
    else validShape.push(item);
  }
  const container = Array.isArray(parsed) ? validShape : { ...parsed, results: validShape, rows: validShape, data: validShape };
  const rows = savedRows(container, names);
  return { rows, checkedAt, malformedArrays };
}

// Load receipt files (or directories of *.json files) without modifying anything on disk.
export function loadReceiptFiles(paths) {
  const files = collectJsonFiles(paths, "receipt");
  return files.map(file => {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const events = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.events) ? parsed.events : null;
    if (!events?.length) throw Error(`Receipt file ${basename(file)} must be a nonempty JSON array of QA events`);
    const explicit = !Array.isArray(parsed) ? parsed.timestamp ?? parsed.recorded_at ?? null : null;
    const fromName = receiptFilenameTimestamp(file);
    const timestamp = explicit != null ? explicit : fromName;
    const submission = !Array.isArray(parsed) ? extractExplicitSubmission(parsed) : null;
    return { timestamp, submission, events };
  });
}

function flattenReceipts(receipts) {
  if (receipts && !Array.isArray(receipts) && Array.isArray(receipts.events)) {
    const batchSubmission = extractExplicitSubmission(receipts);
    const batchTimestamp = receipts.timestamp ?? receipts.recorded_at ?? null;
    return receipts.events.map(event => ({ event, batchTimestamp, batchSubmission }));
  }
  if (!Array.isArray(receipts)) throw Error("Expected an array of receipts or receipt batches");
  const out = [];
  for (const item of receipts) {
    if (item && typeof item === "object" && Array.isArray(item.events)) {
      const batchTimestamp = item.timestamp ?? item.recorded_at ?? null;
      const batchSubmission = extractExplicitSubmission(item);
      for (const event of item.events) out.push({ event, batchTimestamp, batchSubmission });
    } else {
      out.push({ event: item, batchTimestamp: null, batchSubmission: null });
    }
  }
  return out;
}

function normalizeReceipt(entry, submissionMap) {
  const { event: raw, batchTimestamp, batchSubmission } = entry;
  if (!raw || typeof raw !== "object" || typeof raw.uuid !== "string" || !UUID_RE.test(raw.uuid)) return null;
  if (typeof raw.event !== "string" || !QA_EVENTS.has(raw.event)) return null;
  const p = raw.properties;
  if (!p || typeof p !== "object") return null;
  if (!isValidRunId(p.qa_run) || !isValidBuild(p.qa_build)) return null;
  const tool = optStr(p.tool);
  const surface = optStr(p.qa_surface);
  const status = optStr(p.qa_status);
  if (tool === INVALID || surface === INVALID || status === INVALID) return null;
  if (raw.event === "tooldrawer_qa_check") {
    if (!tool || !surface || !QA_STATUSES.has(status)) return null;
  } else if (raw.event === "tooldrawer_qa_run") {
    if (tool !== null || surface !== null || !QA_STATUSES.has(status)) return null;
  } else if (tool !== null || surface !== null || status !== null) {
    return null;
  }
  const metaSubmission = submissionMap.get(p.qa_run) ?? null;
  if (batchSubmission && metaSubmission && batchSubmission !== metaSubmission)
    throw Error("Conflicting submission metadata for QA run");
  const submission = batchSubmission ?? metaSubmission ?? "unknown";
  const timestamp = raw.timestamp ?? raw.recorded_at ?? p.timestamp ?? batchTimestamp ?? null;
  const suite = typeof p.qa_suite === "string" && KNOWN_SUITES.has(p.qa_suite) ? p.qa_suite : "other";
  return {
    uuid: raw.uuid, event: raw.event, qa_run: p.qa_run, qa_build: p.qa_build,
    tool, qa_surface: surface, qa_status: status, qa_suite: suite,
    properties: p, timestamp, submission,
  };
}

function normalizePosthogRow(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw.properties && typeof raw.properties === "object" ? raw.properties : raw;
  const uuid = raw.uuid ?? p.uuid;
  const event = raw.event ?? p.event;
  if (typeof uuid !== "string" || !UUID_RE.test(uuid)) return null;
  if (typeof event !== "string" || !event) return null;
  const qa_run = optStr(raw.qa_run ?? p.qa_run);
  const qa_build = optStr(raw.qa_build ?? p.qa_build);
  const tool = optStr(raw.tool ?? p.tool);
  const qa_surface = optStr(raw.qa_surface ?? p.qa_surface);
  const qa_status = optStr(raw.qa_status ?? p.qa_status);
  if ([qa_run, qa_build, tool, qa_surface, qa_status].includes(INVALID)) return null;
  const timestamp = raw.timestamp ?? p.timestamp ?? null;
  const hasFlag = Object.hasOwn(raw, "counted_as_adoption") || Object.hasOwn(p, "counted_as_adoption");
  const flagRaw = Object.hasOwn(raw, "counted_as_adoption") ? raw.counted_as_adoption : p.counted_as_adoption;
  const hasScope = (Object.hasOwn(p, "release") && p.release !== undefined)
    || (Object.hasOwn(p, "audit_release") && p.audit_release !== undefined)
    || (Object.hasOwn(p, "debug") && p.debug !== undefined);
  return { uuid, event, qa_run, qa_build, tool, qa_surface, qa_status, timestamp, properties: p, hasFlag, flagRaw, hasScope };
}

function parseAdoptionFlag(value) {
  if (value === 0 || value === "0" || value === false || value === "false") return "excluded";
  if (value === 1 || value === "1" || value === true || value === "true") return "leaked";
  return "unverified";
}

function posthogAdoptionState(row) {
  const flagState = row.hasFlag ? parseAdoptionFlag(row.flagRaw) : null;
  const scopeState = row.hasScope
    ? (isTestTraffic(row.properties, typeof row.timestamp === "string" ? row.timestamp : undefined) ? "excluded" : "leaked")
    : null;
  if (flagState === "leaked" || scopeState === "leaked") return "leaked";
  if (flagState === "unverified" || (!flagState && !scopeState)) return "unverified";
  return "excluded";
}

function receiptAdoptionState(receipt) {
  const ts = typeof receipt.timestamp === "string" ? receipt.timestamp : undefined;
  return isTestTraffic(receipt.properties, ts) ? "excluded" : "leaked";
}

function isFresh(timestamp, nowMs, maxAgeMs, maxFutureSkewMs) {
  if (maxAgeMs == null) return true;
  if (timestamp == null) return false;
  const ms = parseTimestamp(timestamp);
  if (!Number.isFinite(ms)) return false;
  const age = nowMs - ms;
  return age <= maxAgeMs && age >= -maxFutureSkewMs;
}

function countRunMismatches(uniqueReceipts) {
  const groups = new Map();
  for (const r of uniqueReceipts) {
    const key = `${r.qa_run}\0${r.qa_suite}`;
    let g = groups.get(key);
    if (!g) {
      g = { checks: 0, passed: 0, skipped: 0, failed: 0, controls: 0, observed: 0, runs: [] };
      groups.set(key, g);
    }
    if (r.event === "tooldrawer_qa_check") {
      g.checks++;
      if (r.qa_status === "passed") g.passed++;
      else if (r.qa_status === "skipped") g.skipped++;
      else g.failed++;
    } else if (r.event === "tooldrawer_qa_control") {
      g.controls++;
      if (r.properties.observed === true) g.observed++;
    } else if (r.event === "tooldrawer_qa_run") {
      g.runs.push(r);
    }
  }
  let mismatches = 0;
  for (const g of groups.values()) {
    if (g.runs.length !== 1 || !g.checks) { mismatches++; continue; }
    const p = g.runs[0].properties;
    const expectedStatus = g.failed > 0 ? "failed" : g.skipped > 0 ? "skipped" : "passed";
    const hasCounts = ["planned", "passed", "failed", "skipped"].every(k => Number.isSafeInteger(p[k]));
    const countsBad = !hasCounts || (
      p.planned !== g.checks || p.passed !== g.passed || p.failed !== g.failed || p.skipped !== g.skipped
      || p.controls !== g.controls
      || p.observed !== g.observed
    );
    if (countsBad || g.runs[0].qa_status !== expectedStatus) mismatches++;
  }
  return mismatches;
}

const emptySuite = () => ({
  expected: 0, matched: 0, missing: 0, unmatched_unknown: 0,
  disabled_suppressed: 0, disabled_delivered: 0,
  duplicate_receipts: 0, duplicate_rows: 0, wrong: 0, stale: 0, adoption: 0,
});

export function reconcileDaily(receipts, posthogInput, options = {}) {
  const maxAgeMs = parseMaxAge(options.maxAge ?? DEFAULT_MAX_AGE);
  const nowMs = options.now != null ? parseTimestamp(options.now) : Date.now();
  if (maxAgeMs != null && !Number.isFinite(nowMs)) throw Error("Invalid --now timestamp");
  const maxFutureSkewMs = options.maxFutureSkewMs ?? DEFAULT_MAX_FUTURE_SKEW_MS;
  const expectedBuild = options.expectedBuild ?? null;
  if (expectedBuild != null && !isValidBuild(expectedBuild)) throw Error("Invalid expected build");
  const allowExtraRows = Boolean(options.allowExtraRows);
  const submissionMap = parseSubmissionMeta(options.submissionByRun ?? options.runMeta ?? null);

  const flat = flattenReceipts(receipts);
  const { rows: rawPosthogRows, checkedAt, malformedArrays } = parsePosthogExport(posthogInput);
  const exportStale = maxAgeMs != null && checkedAt != null && !isFresh(checkedAt, nowMs, maxAgeMs, maxFutureSkewMs);

  const out = {
    receipt_entries: flat.length,
    posthog_rows: rawPosthogRows.length + malformedArrays,
    expected: 0,
    matched: 0,
    missing: 0,
    unmatched_unknown: 0,
    disabled_suppressed: 0,
    disabled_delivered: 0,
    duplicate_receipts: 0,
    duplicate_rows: 0,
    wrong: 0,
    stale: 0,
    adoption: { leaked: 0, unverified: 0, total: 0 },
    submission: {
      attempted: { expected: 0, matched: 0, missing: 0, duplicate_receipts: 0, duplicate_rows: 0, wrong: 0, stale: 0, adoption: 0 },
      disabled: { expected: 0, suppressed: 0, unexpected_delivery: 0, duplicate_receipts: 0, stale: 0, adoption: 0 },
      unknown: { expected: 0, matched: 0, unmatched: 0, duplicate_receipts: 0, duplicate_rows: 0, wrong: 0, stale: 0, adoption: 0 },
    },
    unknown_rows: 0,
    invalid_receipts: 0,
    invalid_rows: malformedArrays,
    run_mismatches: 0,
    export_stale: exportStale,
    mismatches: { event: 0, run: 0, tool: 0, surface: 0, status: 0, build: 0, expected_build: 0 },
    suites: {},
    surfaces: {},
    ok: false,
  };

  const receiptByUuid = new Map();
  const receiptCounts = new Map();
  for (const entry of flat) {
    const r = normalizeReceipt(entry, submissionMap);
    if (!r) { out.invalid_receipts++; continue; }
    receiptCounts.set(r.uuid, (receiptCounts.get(r.uuid) ?? 0) + 1);
    if (!receiptByUuid.has(r.uuid)) receiptByUuid.set(r.uuid, r);
  }
  out.expected = receiptByUuid.size;
  out.run_mismatches = countRunMismatches(receiptByUuid.values());

  const rowsByUuid = new Map();
  for (const raw of rawPosthogRows) {
    const row = normalizePosthogRow(raw);
    if (!row) { out.invalid_rows++; continue; }
    if (!receiptByUuid.has(row.uuid)) {
      out.unknown_rows++;
      const state = posthogAdoptionState(row);
      if (state === "leaked") out.adoption.leaked++;
      else if (state === "unverified") out.adoption.unverified++;
      continue;
    }
    const list = rowsByUuid.get(row.uuid);
    if (list) list.push(row);
    else rowsByUuid.set(row.uuid, [row]);
  }

  for (const [id, r] of receiptByUuid) {
    const suite = out.suites[r.qa_suite] ??= emptySuite();
    suite.expected++;
    const sub = out.submission[r.submission];
    sub.expected++;
    const surfaceKey = r.qa_surface != null ? (KNOWN_SURFACES.has(r.qa_surface) ? r.qa_surface : "other") : null;
    const surfaceBucket = surfaceKey ? (out.surfaces[surfaceKey] ??= { expected: 0, matched: 0 }) : null;
    if (surfaceBucket) surfaceBucket.expected++;

    const dupReceipt = receiptCounts.get(id) > 1;
    const found = rowsByUuid.get(id) ?? [];
    const absent = found.length === 0;
    const dupRow = found.length > 1;

    if (dupReceipt) { out.duplicate_receipts++; suite.duplicate_receipts++; sub.duplicate_receipts++; }

    let stale = !isFresh(r.timestamp, nowMs, maxAgeMs, maxFutureSkewMs);
    for (const row of found) {
      if (!isFresh(row.timestamp, nowMs, maxAgeMs, maxFutureSkewMs)) stale = true;
    }
    if (stale) { out.stale++; suite.stale++; sub.stale++; }

    let adoptionState = receiptAdoptionState(r);
    for (const row of found) {
      const rowState = posthogAdoptionState(row);
      if (rowState === "leaked") adoptionState = "leaked";
      else if (rowState === "unverified" && adoptionState === "excluded") adoptionState = "unverified";
    }
    if (adoptionState === "leaked") { out.adoption.leaked++; suite.adoption++; sub.adoption++; }
    else if (adoptionState === "unverified") { out.adoption.unverified++; suite.adoption++; sub.adoption++; }

    if (r.submission === "disabled") {
      if (expectedBuild != null && r.qa_build !== expectedBuild) {
        out.mismatches.expected_build++;
        out.wrong++;
        suite.wrong++;
      }
      if (!absent) {
        out.disabled_delivered++;
        suite.disabled_delivered++;
        sub.unexpected_delivery++;
        if (dupRow) { out.duplicate_rows++; suite.duplicate_rows++; }
      } else if (!dupReceipt && !stale && adoptionState === "excluded"
        && (expectedBuild == null || r.qa_build === expectedBuild)) {
        out.disabled_suppressed++;
        suite.disabled_suppressed++;
        sub.suppressed++;
      }
      continue;
    }

    if (absent) {
      if (r.submission === "attempted") {
        out.missing++;
        suite.missing++;
        sub.missing++;
      } else {
        out.unmatched_unknown++;
        suite.unmatched_unknown++;
        sub.unmatched++;
      }
    }
    if (dupRow) { out.duplicate_rows++; suite.duplicate_rows++; sub.duplicate_rows++; }

    let wrong = false;
    if (!dupReceipt && found.length === 1) {
      const row = found[0];
      if (row.event !== r.event) { out.mismatches.event++; wrong = true; }
      if (row.qa_run !== r.qa_run) { out.mismatches.run++; wrong = true; }
      if (row.tool !== r.tool) { out.mismatches.tool++; wrong = true; }
      if (row.qa_surface !== r.qa_surface) { out.mismatches.surface++; wrong = true; }
      if (row.qa_status !== r.qa_status) { out.mismatches.status++; wrong = true; }
      if (row.qa_build !== r.qa_build) { out.mismatches.build++; wrong = true; }
      if (expectedBuild != null && (r.qa_build !== expectedBuild || row.qa_build !== expectedBuild)) {
        out.mismatches.expected_build++;
        wrong = true;
      }
      if (wrong) { out.wrong++; suite.wrong++; sub.wrong++; }
    } else if (expectedBuild != null && r.qa_build !== expectedBuild) {
      out.mismatches.expected_build++;
      out.wrong++;
      suite.wrong++;
      sub.wrong++;
      wrong = true;
    }

    if (!dupReceipt && !absent && !dupRow && !wrong && !stale && adoptionState === "excluded") {
      out.matched++;
      suite.matched++;
      sub.matched++;
      if (surfaceBucket) surfaceBucket.matched++;
    }
  }

  out.adoption.total = out.adoption.leaked + out.adoption.unverified;
  out.ok = out.expected > 0
    && out.matched + out.disabled_suppressed === out.expected
    && out.missing === 0
    && out.unmatched_unknown === 0
    && out.disabled_delivered === 0
    && out.duplicate_receipts === 0
    && out.duplicate_rows === 0
    && out.wrong === 0
    && out.stale === 0
    && out.adoption.total === 0
    && out.invalid_receipts === 0
    && out.invalid_rows === 0
    && out.run_mismatches === 0
    && !out.export_stale
    && (allowExtraRows || out.unknown_rows === 0);
  return out;
}

function formatSummary(r) {
  const parts = [
    `${r.matched}/${r.expected} matched`,
    `attempted=${r.submission.attempted.matched}/${r.submission.attempted.expected}`,
    `disabled_suppressed=${r.disabled_suppressed}`,
    `unknown_unmatched=${r.unmatched_unknown}`,
    `missing=${r.missing}`,
    `dup_receipts=${r.duplicate_receipts}`,
    `dup_rows=${r.duplicate_rows}`,
    `wrong=${r.wrong}`,
    `stale=${r.stale}`,
    `adoption=${r.adoption.total}`,
    `unknown_rows=${r.unknown_rows}`,
    `invalid=${r.invalid_receipts + r.invalid_rows}`,
    `run_mismatches=${r.run_mismatches}`,
  ];
  if (r.disabled_delivered) parts.push(`disabled_delivered=${r.disabled_delivered}`);
  if (r.export_stale) parts.push("export_stale=true");
  return `${r.ok ? "RECONCILED" : "UNRECONCILED"}: ${parts.join(", ")}`;
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        posthog: { type: "string" },
        receipt: { type: "string", multiple: true },
        "run-meta": { type: "string", multiple: true },
        "max-age": { type: "string" },
        now: { type: "string" },
        build: { type: "string" },
        "allow-extra-rows": { type: "boolean" },
        json: { type: "boolean" },
      },
    }));
  } catch (error) {
    refuse(error.message.split(". To specify")[0], import.meta);
  }
  for (const key of ["posthog", "max-age", "now", "build"]) {
    if (values[key] === "") refuse(`--${key} is empty. Give it a value or leave it out.`, import.meta);
  }
  const receiptPaths = [...(values.receipt ?? []), ...positionals];
  const metaPaths = values["run-meta"] ?? [];
  if (receiptPaths.some(p => p === "")) refuse("--receipt is empty. Give a file or directory path.", import.meta);
  if (metaPaths.some(p => p === "")) refuse("--run-meta is empty. Give a file or directory path.", import.meta);
  if (!values.posthog) refuse("Missing --posthog <rows.json>.", import.meta);
  if (!receiptPaths.length) refuse("Give at least one receipt file or directory.", import.meta);

  try {
    const batches = loadReceiptFiles(receiptPaths);
    const submissionByRun = loadSubmissionMeta(metaPaths);
    const posthogRaw = readFileSync(values.posthog, "utf8");
    const result = reconcileDaily(batches, posthogRaw, {
      maxAge: values["max-age"] ?? DEFAULT_MAX_AGE,
      now: values.now ?? Date.now(),
      expectedBuild: values.build ?? null,
      allowExtraRows: Boolean(values["allow-extra-rows"]),
      submissionByRun,
    });
    console.log(values.json ? JSON.stringify(result, null, 2) : formatSummary(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    console.error("reconcile-daily: " + (error instanceof SyntaxError ? "Invalid JSON input" : error.message));
    process.exitCode = 2;
  }
}
