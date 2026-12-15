// Offline performance aggregation of exported PostHog `td_run_finished` events.
// Reads only the array it is given and returns compact p50/p95 timings and counts
// grouped by allowlisted tool (voice/transcribe), backend, warm, and cache.
// Never emits uuids, distinct ids, timestamps, or raw strings. Missing values stay null.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";
import { eventTime, qselect, DEDUPED_UUIDS } from "./journeys.mjs";

const LIVE_TOOLS = new Set(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => t.id));
export const TARGET_TOOLS = Object.freeze(["voice", "transcribe"].filter((id) => LIVE_TOOLS.has(id)));
export const BACKENDS = Object.freeze([...eventSchema.options.backend]);
export const TIMING_FIELDS = Object.freeze([
  "load_ms",
  "import_ms",
  "init_ms",
  "read_ms",
  "decode_ms",
  "blocked_ms",
  "download_ms",
  "verify_ms",
  "compute_ms",
  "first_ms",
  "ms",
  "processed_ms",
]);

const TARGET_SET = new Set(TARGET_TOOLS);
const BACKEND_SET = new Set(BACKENDS);
const ENDINGS = new Set(eventSchema.actions.run_finished);
const SUCCESSES = new Set(["ready", "step_complete"]);
const MAX_MS = eventSchema.numeric.ms;

const nonEmptyStr = (v) => typeof v === "string" && v.length > 0;
const isBoundedMs = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_MS;

function summarizeTimings(arr) {
  const len = arr.length;
  if (!len) return { count: 0, p50: null, p95: null };
  if (len === 1) return { count: 1, p50: arr[0], p95: arr[0] };
  const k50 = Math.ceil(0.5 * len) - 1;
  const k95 = Math.ceil(0.95 * len) - 1;
  const p50 = qselect(arr, k50, 0, len - 1);
  const p95 = k95 === k50 ? p50 : qselect(arr, k95, k50 + 1, len - 1);
  return { count: len, p50, p95 };
}

const cmpStr = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);
const cmpBool = (a, b) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : Number(a) - Number(b));

/**
 * @param {Array<{event:string, uuid:string, distinct_id:string, timestamp:string, properties:object}>} events
 * @returns {{rows: object[], excluded: Record<string, number>}}
 */
export function performanceReport(events) {
  const excluded = {
    invalid: 0,
    duplicate_events: 0,
    non_ready: 0,
    other_tools: 0,
  };
  const listIn = Array.isArray(events) ? events : [];
  const seen = listIn[DEDUPED_UUIDS] === true ? null : new Set();
  const buckets = new Map();

  for (let idx = 0; idx < listIn.length; idx++) {
    const e = listIn[idx];
    if (e?.event !== "td_run_finished") continue;
    const p = e.properties;
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !ENDINGS.has(p.action) ||
      !LIVE_TOOLS.has(p.tool) ||
      !nonEmptyStr(e.uuid) ||
      !nonEmptyStr(e.distinct_id) ||
      (p.distinct_id !== undefined && p.distinct_id !== e.distinct_id) ||
      typeof e.timestamp !== "string" ||
      !Number.isFinite(eventTime(e))
    ) {
      excluded.invalid++;
      continue;
    }

    const backend =
      p.backend === undefined || p.backend === null ? null : BACKEND_SET.has(p.backend) ? p.backend : undefined;
    const warm = p.warm === undefined || p.warm === null ? null : typeof p.warm === "boolean" ? p.warm : undefined;
    const cache = p.cache === undefined || p.cache === null ? null : typeof p.cache === "boolean" ? p.cache : undefined;
    if (backend === undefined || warm === undefined || cache === undefined) {
      excluded.invalid++;
      continue;
    }

    if (seen) {
      if (seen.has(e.uuid)) {
        excluded.duplicate_events++;
        continue;
      }
      seen.add(e.uuid);
    }

    if (!TARGET_SET.has(p.tool)) {
      excluded.other_tools++;
      continue;
    }

    if (!SUCCESSES.has(p.action)) {
      excluded.non_ready++;
      continue;
    }

    const key = `${p.tool}|${backend ?? ""}|${warm ?? ""}|${cache ?? ""}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        tool: p.tool,
        backend,
        warm,
        cache,
        runs: 0,
        load_ms: [],
        import_ms: [],
        init_ms: [],
        read_ms: [],
        decode_ms: [],
        blocked_ms: [],
        download_ms: [],
        verify_ms: [],
        compute_ms: [],
        first_ms: [],
        ms: [],
        processed_ms: [],
      };
      buckets.set(key, bucket);
    }
    bucket.runs++;
    let v;
    if ((v = p.load_ms) !== undefined && isBoundedMs(v)) bucket.load_ms.push(v);
    if ((v = p.import_ms) !== undefined && isBoundedMs(v)) bucket.import_ms.push(v);
    if ((v = p.init_ms) !== undefined && isBoundedMs(v)) bucket.init_ms.push(v);
    if ((v = p.read_ms) !== undefined && isBoundedMs(v)) bucket.read_ms.push(v);
    if ((v = p.decode_ms) !== undefined && isBoundedMs(v)) bucket.decode_ms.push(v);
    if ((v = p.blocked_ms) !== undefined && isBoundedMs(v)) bucket.blocked_ms.push(v);
    if ((v = p.download_ms) !== undefined && isBoundedMs(v)) bucket.download_ms.push(v);
    if ((v = p.verify_ms) !== undefined && isBoundedMs(v)) bucket.verify_ms.push(v);
    if ((v = p.compute_ms) !== undefined && isBoundedMs(v)) bucket.compute_ms.push(v);
    if ((v = p.first_ms) !== undefined && isBoundedMs(v)) bucket.first_ms.push(v);
    if ((v = p.ms) !== undefined && isBoundedMs(v)) bucket.ms.push(v);
    if ((v = p.processed_ms) !== undefined && isBoundedMs(v)) bucket.processed_ms.push(v);
  }

  const rows = [];
  for (const b of buckets.values()) {
    rows.push({
      tool: b.tool,
      backend: b.backend,
      warm: b.warm,
      cache: b.cache,
      runs: b.runs,
      timings: {
        load_ms: summarizeTimings(b.load_ms),
        import_ms: summarizeTimings(b.import_ms),
        init_ms: summarizeTimings(b.init_ms),
        read_ms: summarizeTimings(b.read_ms),
        decode_ms: summarizeTimings(b.decode_ms),
        blocked_ms: summarizeTimings(b.blocked_ms),
        download_ms: summarizeTimings(b.download_ms),
        verify_ms: summarizeTimings(b.verify_ms),
        compute_ms: summarizeTimings(b.compute_ms),
        first_ms: summarizeTimings(b.first_ms),
        ms: summarizeTimings(b.ms),
        processed_ms: summarizeTimings(b.processed_ms),
      },
    });
  }
  rows.sort(
    (a, b) =>
      cmpStr(a.tool, b.tool) ||
      cmpStr(a.backend, b.backend) ||
      cmpBool(a.warm, b.warm) ||
      cmpBool(a.cache, b.cache),
  );

  return { rows, excluded };
}
