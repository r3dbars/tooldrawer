// Offline performance aggregation of exported PostHog `td_run_finished` events.
// Reads only the array it is given and returns compact p50/p95 timings and counts
// grouped by allowlisted tool (voice/transcribe), backend, warm, and cache.
// Never emits uuids, distinct ids, timestamps, or raw strings. Missing values stay null.
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema } from "../../src/worker/observability.js";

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
const boundedMs = (v) => (Number.isInteger(v) && v >= 0 && v <= MAX_MS ? v : null);

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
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
  const seen = new Set();
  const buckets = new Map();

  for (const e of Array.isArray(events) ? events : []) {
    if (e?.event !== "td_run_finished") continue;
    const p = e.properties;
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      !nonEmptyStr(e.uuid) ||
      !nonEmptyStr(e.distinct_id) ||
      (p.distinct_id !== undefined && p.distinct_id !== e.distinct_id) ||
      typeof e.timestamp !== "string" ||
      !Number.isFinite(Date.parse(e.timestamp)) ||
      !ENDINGS.has(p.action) ||
      !LIVE_TOOLS.has(p.tool)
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

    if (seen.has(e.uuid)) {
      excluded.duplicate_events++;
      continue;
    }
    seen.add(e.uuid);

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
        samples: Object.fromEntries(TIMING_FIELDS.map((f) => [f, []])),
      };
      buckets.set(key, bucket);
    }
    bucket.runs++;
    for (const field of TIMING_FIELDS) {
      const value = boundedMs(p[field]);
      if (value !== null) bucket.samples[field].push(value);
    }
  }

  const rows = [...buckets.values()]
    .map(({ tool, backend, warm, cache, runs, samples }) => ({
      tool,
      backend,
      warm,
      cache,
      runs,
      timings: Object.fromEntries(
        TIMING_FIELDS.map((field) => {
          const sorted = samples[field].sort((a, b) => a - b);
          return [
            field,
            {
              count: sorted.length,
              p50: percentile(sorted, 0.5),
              p95: percentile(sorted, 0.95),
            },
          ];
        }),
      ),
    }))
    .sort(
      (a, b) =>
        cmpStr(a.tool, b.tool) ||
        cmpStr(a.backend, b.backend) ||
        cmpBool(a.warm, b.warm) ||
        cmpBool(a.cache, b.cache),
    );

  return { rows, excluded };
}
