// Generate a narrow HogQL projection. Exclude free-form properties and person data.
// Fetch one more row than the scorer accepts so a full window can't be silently cut.
import { outsideQa, QA_WINDOWS } from "../voice-dashboard.mjs";
import { MAX_EVENTS } from "./handoffs.mjs";
import { eventSchema } from "../../src/worker/observability.js";

const keys = [
  "release", "audit_release", "app_build", "rate_pct", "save_only", "stalls", "missing_events", "surface", "client", "player", "reused", "chunks", "tool", "action", "run", "workflow", "call_id", "retry_of",
  "session_evidence", "route", "outcome", "top_match", "batch", "intent", "intent_source", "missing_capability",
  "$mcp_session_id", "$mcp_client_name", "$mcp_tool_name", "$mcp_is_error", "$mcp_error_type",
  "browser", "problem", "model", "backend", "warm", "cache", "fallback", "retry", "edited", "regenerated",
  "silent", "check", "items", "issues", "experiment", "variant", "return_band", "processed_s", "audio_s",
  "hidden", "heap_pct", "long_tasks", "transfer_kb", "mirror_fallback", "threads",
  ...Object.keys(eventSchema.numeric).filter(k => k === "ms" || k.endsWith("_ms")),
];

export function exportQuery(previous = false) {
  const events = ["$mcp_tool_call", ...Object.keys(eventSchema.actions).map(name => "td_" + name)];
  return [
    "SELECT uuid, timestamp, distinct_id, event,",
    keys.map(key => "  properties.`" + key + "` AS `" + key + "`").join(",\n"),
    "FROM events",
    "WHERE event IN (" + events.map(name => "'" + name + "'").join(", ") + ")",
    "  AND properties.release != 'local' AND properties.audit_release IS NULL",
    "  AND (properties.tool != 'voice' OR properties.tool IS NULL OR " + outsideQa(QA_WINDOWS) + ")",
    "  AND timestamp >= toStartOfDay(now()) - INTERVAL " + (previous ? 14 : 7) + " DAY",
    "  AND timestamp < toStartOfDay(now())" + (previous ? " - INTERVAL 7 DAY" : ""),
    "ORDER BY timestamp, uuid LIMIT " + (MAX_EVENTS + 1),
  ].join("\n");
}

// The PostHog connector can return pipe-delimited rows after taxonomy warnings.
// This parser accepts only our fixed projection, which contains no free text.
export const columns = ["uuid", "timestamp", "distinct_id", "event", ...keys];
export function connectorRows(text, projection = columns) {
  const lines = text.trimEnd().split(/\r?\n/);
  const start = lines.indexOf(projection.join("|"));
  if (start < 0 || lines.length - start - 1 > MAX_EVENTS) throw Error("Invalid connector export");
  return lines.slice(start + 1).map(line => {
    const values = line.split("|");
    if (values.length !== projection.length) throw Error("Incomplete connector export");
    return Object.fromEntries(projection.map((key,i) => [key, values[i] === "(null)" ? null : values[i]]));
  });
}

export function normalizeProperties(properties) {
  const out = {};
  for (const key of keys) {
    let value = properties[key];
    if (value == null) continue;
    if (typeof value === "string") {
      if (Object.hasOwn(eventSchema.numeric, key) && /^\d+(?:\.0+)?$/.test(value)) value = Number(value);
      if ((eventSchema.binary.has(key) || key === "batch" || key === "$mcp_is_error") &&
          /^(true|false)$/i.test(value)) value = value.toLowerCase() === "true";
    }
    out[key] = value;
  }
  if (!out.$mcp_session_id && properties.$session_id) out.$mcp_session_id = properties.$session_id;
  return out;
}
