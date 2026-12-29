// Generate a narrow HogQL projection. Exclude free-form properties and person data.
// Fetch one more row than the scorer accepts so a full window can't be silently cut.
import { ADOPTION_SQL } from "../posthog-scope.mjs";
import { MAX_EVENTS } from "./handoffs.mjs";
import { eventSchema } from "../../src/worker/event-schema.js";
import { isDiagnostic } from "./diagnostic-events.mjs";

// Model labels that td_model_load carries and other events reach through their `load` ID. Runs,
// first values and model errors name only the load (src/ui/metrics.js), so the readers join them.
export const LOAD_LABELS = Object.freeze(["model_rev", "model_variant", "runtime"]);

const keys = [
  "release", "audit_release", "debug", "app_build", "rate_pct", "save_only", "stalls", "missing_events", "surface", "client", "player", "reused", "chunks", "tool", "action", "run", "workflow", "call_id", "retry_of",
  "session_evidence", "route", "outcome", "top_match", "batch", "intent", "intent_source", "missing_capability",
  "$mcp_session_id", "$mcp_client_name", "$mcp_tool_name", "$mcp_is_error", "$mcp_error_type",
  "browser", "problem", "model", "backend", "warm", "cache", "fallback", "retry", "edited", "regenerated",
  "silent", "check", "items", "issues", "experiment", "variant", "return_band", "processed_s", "audio_s",
  "hidden", "heap_pct", "long_tasks", "transfer_kb", "mirror_fallback", "compact", "threads", "fallback_reason",
  // Cohort dimensions for regressions (COHORT_KEYS). All basic diagnostics; browser, client,
  // backend and model are above, and model is detailed only.
  "host_app", "platform", "device_class", "os_major", "gpu_vendor",
  // Browser major version (0 when the user agent names none, as in chat-app webviews), the model
  // family, a run's or error's stage and code, and the random ID of the model load it used.
  "major", "model_id", "stage", "err_code", "load",
  // Which pinned file, weight variant and library ran the load: from the event, or else joined
  // from the td_model_load events of its `load` (see loadJoin).
  ...LOAD_LABELS,
  ...Object.keys(eventSchema.numeric).filter(k => k === "ms" || k.endsWith("_ms")),
];

const windowStart = previous => "toStartOfDay(now()) - INTERVAL " + (previous ? 14 : 7) + " DAY";
const windowEnd = previous => "toStartOfDay(now())" + (previous ? " - INTERVAL 7 DAY" : "");

// A LEFT JOIN, as `ml`, from each load ID to the last value of each model label its td_model_load
// events sent. Loads up to a day before the window count, so a run early in the window keeps its
// load. Labels and IDs only; one row per load, so the join never adds rows.
export function loadJoin(previous = false) {
  const pick = k => "  nullIf(argMaxIf(toString(properties.`" + k + "`), timestamp, properties.`" + k + "` IS NOT NULL), '') AS `" + k + "`";
  return [
    "LEFT JOIN (",
    "SELECT toString(properties.`load`) AS load_id,",
    LOAD_LABELS.map(pick).join(",\n"),
    "FROM events",
    "WHERE event = 'td_model_load' AND properties.`load` IS NOT NULL",
    "  AND " + ADOPTION_SQL,
    "  AND timestamp >= " + windowStart(previous) + " - INTERVAL 1 DAY",
    "  AND timestamp < " + windowEnd(previous),
    "GROUP BY load_id",
    ") AS ml ON toString(properties.`load`) = ml.load_id",
  ];
}
// A model label from the event itself, else from its load.
export const loadLabelSql = k => "ifNull(properties.`" + k + "`, ml.`" + k + "`)";

// The seven-day windows and test-traffic exclusions of the weekly export, one clause per line.
// Other weekly queries (scripts/analytics/diagnostics-summary.mjs) share them so both windows match.
export function exportScope(previous = false) {
  return [
    ADOPTION_SQL,
    "timestamp >= " + windowStart(previous),
    "timestamp < " + windowEnd(previous),
  ];
}

// A keyset cursor: the timestamp and uuid of the last row of the previous page.
export const CURSOR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})?$/;
export const CURSOR_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The events the report reads. Diagnostic events (td_error, td_model_load, td_panel, td_control)
// feed no report module and td_control is high volume, so they would only use up a bounded export.
export function exportEvents() {
  return ["$mcp_tool_call", ...Object.keys(eventSchema.actions).map(name => "td_" + name)].filter(name => !isDiagnostic(name));
}

// Options for paged pulls (scripts/telemetry-pull.mjs):
//   after  { timestamp, uuid } of the last row already fetched; rows strictly after it follow
//   limit  rows per page, at most MAX_EVENTS + 1
//   count  return one row with the window's total row count instead of the rows
export function exportQuery(previous = false, { after, limit = MAX_EVENTS + 1, count = false } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_EVENTS + 1) throw Error("Export page size out of range");
  if (after && !(CURSOR_TIMESTAMP.test(after.timestamp ?? "") && CURSOR_UUID.test(after.uuid ?? "")))
    throw Error("Invalid export cursor");
  if (after && count) throw Error("A count covers the whole window");
  const events = exportEvents();
  const ts = after && "toDateTime64('" + after.timestamp + "', 6)", id = after && "toUUID('" + after.uuid + "')";
  const from = windowStart(previous), to = windowEnd(previous);
  return [
    ...(count ? ["SELECT count() AS `rows`, toString(" + from + ") AS window_from, toString(" + to + ") AS window_to"] : [
      "SELECT uuid, timestamp, distinct_id, event,",
      keys.map(key => "  " + (LOAD_LABELS.includes(key) ? loadLabelSql(key) : "properties.`" + key + "`") + " AS `" + key + "`").join(",\n"),
    ]),
    "FROM events",
    // One row per load, so the count (which skips the join) still matches the pages.
    ...(count ? [] : loadJoin(previous)),
    "WHERE event IN (" + events.map(name => "'" + name + "'").join(", ") + ")",
    ...exportScope(previous).slice(0, 1).map(clause => "  AND " + clause),
    "  AND timestamp >= " + from,
    "  AND timestamp < " + to,
    ...(after ? ["  AND (timestamp > " + ts + " OR (timestamp = " + ts + " AND uuid > " + id + "))"] : []),
    ...(count ? [] : ["ORDER BY timestamp, uuid LIMIT " + limit]),
  ].join("\n");
}

const NUM_RE = /^\d+(?:\.0+)?$/;
const BOOL_RE = /^(true|false)$/i;
const CRLF_RE = /\r?\n/;
const KEY_COUNT = keys.length;
const KEY_KINDS = new Uint8Array(KEY_COUNT);
const KEY_KIND_MAP = Object.create(null);
const KEY_INDEX_MAP = Object.create(null);
for (let i = 0; i < KEY_COUNT; i++) {
  const k = keys[i];
  const kind = Object.hasOwn(eventSchema.numeric, k) ? 1
    : (eventSchema.binary.has(k) || k === "batch" || k === "$mcp_is_error") ? 2 : 0;
  KEY_KINDS[i] = kind;
  KEY_KIND_MAP[k] = kind;
  KEY_INDEX_MAP[k] = i;
}
const scratchIdx = new Int32Array(KEY_COUNT);
const scratchVal = new Array(KEY_COUNT);

function coerceString(value, kind) {
  if (kind === 1) {
    const c = value.charCodeAt(0);
    if (c >= 48 && c <= 57 && NUM_RE.test(value)) return Number(value);
  } else if (kind === 2) {
    if (value === "true" || value === "True" || value === "TRUE") return true;
    if (value === "false" || value === "False" || value === "FALSE") return false;
    const len = value.length;
    if ((len === 4 || len === 5) && BOOL_RE.test(value)) {
      const c = value.charCodeAt(0);
      return c === 116 || c === 84;
    }
  }
  return value;
}

// The rows of a saved report query, as objects. Takes {columns, results}, an array of rows, JSON text
// of either, or the connector's pipe table with its header. Anything else, such as a saved error, is
// refused: read as no rows, it would say that nobody used ToolDrawer.
export function savedRows(input, columns) {
  if (typeof input === "string") {
    const text = input.trim();
    if (!/^[[{]/.test(text)) return pipeRows(text, columns);
    input = JSON.parse(text);
  }
  if (input?.hasMore || input?.has_more || input?.next) throw Error("The response has another page. Narrow the window.");
  const rows = Array.isArray(input) ? input : input?.results ?? input?.rows ?? input?.data;
  if (!Array.isArray(rows)) throw Error("No rows in this file. Save the query's own response, with its results.");
  const names = input.columns ?? columns;
  return rows.map(row => Array.isArray(row) ? Object.fromEntries(names.map((name, i) => [name, row[i]])) : row);
}

function pipeRows(text, columns) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  // A query may call a column client_key where the report says client.
  const header = lines.findIndex(line => line.replaceAll("_key", "") === columns.join("|"));
  if (header < 0) throw Error("Missing the column header " + columns.join("|"));
  return lines.slice(header + 1).map(line => {
    const cells = line.split("|");
    if (cells.length !== columns.length) throw Error("Incomplete row");
    return Object.fromEntries(columns.map((name, i) => [name, cells[i]]));
  });
}

// The PostHog connector can return pipe-delimited rows after taxonomy warnings.
// This parser accepts only our fixed projection, which contains no free text.
export const columns = ["uuid", "timestamp", "distinct_id", "event", ...keys];
const DEFAULT_HEADER = columns.join("|");
const DEFAULT_NULL_ROW = Object.fromEntries(columns.map(k => [k, null]));

export function connectorRows(text, projection = columns) {
  const lines = text.trimEnd().split(CRLF_RE);
  const isDefault = projection === columns;
  const header = isDefault ? DEFAULT_HEADER : projection.join("|");
  const start = lines.indexOf(header);
  const rowCount = lines.length - start - 1;
  if (start < 0 || rowCount > MAX_EVENTS) throw Error("Invalid connector export");
  const projLen = projection.length;
  const tpl = isDefault ? DEFAULT_NULL_ROW : Object.fromEntries(projection.map(k => [k, null]));
  const out = new Array(rowCount);
  for (let r = start + 1, o = 0; r < lines.length; r++, o++) {
    const line = lines[r];
    const obj = { ...tpl };
    let pos = 0, col = 0;
    while (true) {
      const next = line.indexOf("|", pos);
      const end = next < 0 ? line.length : next;
      if (col >= projLen) throw Error("Incomplete connector export");
      if (!(end - pos === 6 && line.charCodeAt(pos) === 40 && line.charCodeAt(pos + 1) === 110 &&
            line.charCodeAt(pos + 2) === 117 && line.charCodeAt(pos + 3) === 108 &&
            line.charCodeAt(pos + 4) === 108 && line.charCodeAt(pos + 5) === 41)) {
        obj[projection[col]] = line.slice(pos, end);
      }
      col++;
      if (next < 0) break;
      pos = next + 1;
    }
    if (col !== projLen) throw Error("Incomplete connector export");
    out[o] = obj;
  }
  return out;
}

export function normalizeProperties(properties) {
  let n = 0;
  let last = -1;
  let sorted = true;
  for (const key in properties) {
    const idx = KEY_INDEX_MAP[key];
    if (idx === undefined) continue;
    let value = properties[key];
    if (value == null) continue;
    if (typeof value === "string") {
      const kind = KEY_KINDS[idx];
      if (kind !== 0) value = coerceString(value, kind);
    }
    if (idx < last) sorted = false;
    last = idx;
    scratchIdx[n] = idx;
    scratchVal[n] = value;
    n++;
  }
  if (!sorted) {
    for (let i = 1; i < n; i++) {
      const k = scratchIdx[i], v = scratchVal[i];
      let j = i - 1;
      while (j >= 0 && scratchIdx[j] > k) {
        scratchIdx[j + 1] = scratchIdx[j];
        scratchVal[j + 1] = scratchVal[j];
        j--;
      }
      scratchIdx[j + 1] = k;
      scratchVal[j + 1] = v;
    }
  }
  const out = {};
  for (let i = 0; i < n; i++) {
    out[keys[scratchIdx[i]]] = scratchVal[i];
    scratchVal[i] = null;
  }
  if (!out.$mcp_session_id && properties.$session_id) out.$mcp_session_id = properties.$session_id;
  return out;
}

// Fast property normalizer for internal consumers that do not depend on key order.
export function normalizePropertiesFast(properties) {
  const out = {};
  for (const key in properties) {
    const kind = KEY_KIND_MAP[key];
    if (kind === undefined) continue;
    let value = properties[key];
    if (value == null) continue;
    if (typeof value === "string" && kind !== 0) value = coerceString(value, kind);
    out[key] = value;
  }
  if (!out.$mcp_session_id && properties.$session_id) out.$mcp_session_id = properties.$session_id;
  return out;
}

export { KEY_KIND_MAP, coerceString };
