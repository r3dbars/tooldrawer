// Reconcile opt-in failure reports in PostHog with Sentry receipts. Offline, counts only.
// Mirrors forward() in src/worker/observability.js: every accepted td_issue event, and every
// td_* event whose action is failed, timeout or blocked, is sent to Sentry under event_id =
// the PostHog uuid without dashes, release = RELEASE_SHA and environment "production".
// $mcp_tool_call rows never reach Sentry. A failure is verified only by exactly one row with
// its event id, release and environment. Everything else fails closed and is only counted.

import { eventSchema } from "../../src/worker/observability.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eventId = /^[a-f0-9]{32}$/;
const release = /^[a-f0-9]{7,40}$/;
export const FAILURE_ACTIONS = ["failed", "timeout", "blocked"];
export const ENVIRONMENT = "production";

export function sentryExpected(event, action) {
  return typeof event === "string" && event.startsWith("td_") &&
    (event === "td_issue" || FAILURE_ACTIONS.includes(action));
}

export function reconcileSentry(events, sentryRows, {environment = ENVIRONMENT} = {}) {
  if (!["production", "audit"].includes(environment)) throw Error("Invalid receipt environment");
  if (!Array.isArray(events) || !Array.isArray(sentryRows)) throw Error("Expected event and Sentry row arrays");
  const out = {
    failures: 0, verified: 0, missing: 0, wrong_release: 0, wrong_environment: 0,
    duplicate_events: 0, duplicate_rows: 0, unknown_rows: 0, invalid_rows: 0, skipped_events: 0, ok: false,
  };

  // A uuid seen twice is ambiguous even when only one copy is a failure.
  const seen = new Map(), failures = new Map();
  for (const e of events) {
    const p = e?.properties;
    if (!e || typeof e !== "object" || typeof e.event !== "string" || !p || typeof p !== "object") {
      out.skipped_events++;
      continue;
    }
    const failure = sentryExpected(e.event, p.action);
    const kind = e.event.slice(3);
    const known = e.event === "$mcp_tool_call" || (e.event.startsWith("td_") &&
      Object.hasOwn(eventSchema.actions, kind) && eventSchema.actions[kind].includes(p.action));
    if (!known || typeof e.uuid !== "string" || !uuid.test(e.uuid)) {
      out.skipped_events++;
      continue;
    }
    const id = e.uuid.replaceAll("-", "");
    seen.set(id, (seen.get(id) || 0) + 1);
    const audit = environment === "audit";
    const build = audit ? p.audit_release : p.release;
    if (typeof build !== "string" || !release.test(build) || (audit ? p.release !== "local" : p.audit_release != null)) {
      out.skipped_events++;
      continue;
    }
    if (failure) failures.set(id, build);
  }

  const rows = new Map();
  for (const row of sentryRows) {
    if (!row || typeof row !== "object" || typeof row.event_id !== "string" || !eventId.test(row.event_id)) {
      out.invalid_rows++;
      continue;
    }
    if (!failures.has(row.event_id)) {
      out.unknown_rows++;
      continue;
    }
    const list = rows.get(row.event_id);
    if (list) list.push(row);
    else rows.set(row.event_id, [row]);
  }

  // Each failure lands in exactly one bucket, so the buckets sum to `failures`.
  for (const [id, expected] of failures) {
    out.failures++;
    const found = rows.get(id);
    if (seen.get(id) > 1) out.duplicate_events++;
    else if (!found) out.missing++;
    else if (found.length > 1) out.duplicate_rows++;
    else if (found[0].release !== expected) out.wrong_release++;
    else if (found[0].environment !== environment) out.wrong_environment++;
    else out.verified++;
  }
  // An empty window proves nothing about delivery, so it is not ok either.
  out.ok = out.failures > 0 && out.verified === out.failures &&
    !out.unknown_rows && !out.invalid_rows && !out.skipped_events;
  return out;
}

// Accept a complete, narrow projection on stdin. Never echo a malformed input.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = JSON.parse(readFileSync(0,"utf8"));
    if (process.argv.length !== 2 || !Number.isSafeInteger(data.expected) || data.expected < 1 ||
        data.events.length !== data.expected || data.next || data.hasMore || data.events.length > 200000)
      throw Error();
    const result = reconcileSentry(data.events, data.rows, {environment:data.environment});
    console.log(JSON.stringify(result,null,2));
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.error("Expected complete JSON with expected, events, rows and optional environment on stdin.");
    process.exitCode = 2;
  }
}
