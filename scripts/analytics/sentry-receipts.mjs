// Reconcile opt-in failure reports in PostHog with Sentry receipts. Offline, counts only.
// Mirrors sentryWorthy() in src/worker/observability.js: every accepted td_issue and td_error event,
// and every other td_* event whose action is failed, timeout or blocked, is sent to Sentry under
// event_id = the PostHog uuid without dashes, release = RELEASE_SHA and environment "production".
// Audit probes (environment "audit") reach PostHog as release "local" with audit_release set to
// RELEASE_SHA, and Sentry with that same release in the "audit" environment.
// $mcp_tool_call rows never reach Sentry. A failure is verified only by exactly one row with
// its event id, release and environment. Everything else fails closed and is only counted.
// td_model_load, td_panel and td_control never reach Sentry: a failed model load is reported once,
// by the td_error the client sends with it.
//
//   node scripts/analytics/sentry-receipts.mjs < receipts.json   { expected, events, rows, environment? }

import { readFileSync } from "node:fs";
import { isMain, readArgs } from "../args.mjs";
import { eventSchema } from "../../src/worker/event-schema.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eventId = /^[a-f0-9]{32}$/;
const release = /^[a-f0-9]{7,40}$/;
export const FAILURE_ACTIONS = ["failed", "timeout", "blocked"];
const FAILURE_ACTION_SET = new Set(FAILURE_ACTIONS);
const ACTION_BY_EVENT = new Map(
  Object.entries(eventSchema.actions).map(([k, list]) => ["td_" + k, new Set(list)]),
);
export const ENVIRONMENT = "production";
// Always sent, whatever the action (td_error's action is the failing stage).
// td_run_interrupted is the closest signal to a tab killed for memory.
const ALWAYS = new Set(["td_issue", "td_error", "td_run_interrupted"]);
// Never sent, even when the action reads "failed".
const NEVER = new Set(["td_model_load", "td_panel", "td_control"]);

export function sentryExpected(event, action) {
  return typeof event === "string" && event.startsWith("td_") && !NEVER.has(event) &&
    (ALWAYS.has(event) || FAILURE_ACTION_SET.has(action));
}

export function reconcileSentry(events, sentryRows, {environment = ENVIRONMENT} = {}) {
  if (environment !== "production" && environment !== "audit") throw Error("Invalid receipt environment");
  if (!Array.isArray(events) || !Array.isArray(sentryRows)) throw Error("Expected event and Sentry row arrays");
  const out = {
    failures: 0, verified: 0, missing: 0, wrong_release: 0, wrong_environment: 0,
    duplicate_events: 0, duplicate_rows: 0, unknown_rows: 0, invalid_rows: 0, skipped_events: 0, ok: false,
  };

  // A uuid seen twice is ambiguous even when only one copy is a failure.
  // Key `seen` by dashed uuid (avoiding string allocation on non-failure events),
  // and map failure event_id (dashless) -> { expected, rawUuid }.
  const seen = new Map(), failures = new Map();
  const audit = environment === "audit";
  let lastValidRelease = null;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const p = e?.properties;
    if (!e || typeof e !== "object" || typeof e.event !== "string" || !p || typeof p !== "object") {
      out.skipped_events++;
      continue;
    }
    const ev = e.event;
    let known = false;
    if (ev === "$mcp_tool_call") {
      known = true;
    } else {
      const actSet = ACTION_BY_EVENT.get(ev);
      if (actSet && actSet.has(p.action)) known = true;
    }
    const rawId = e.uuid;
    if (!known || typeof rawId !== "string" || rawId.length !== 36 || !uuid.test(rawId)) {
      out.skipped_events++;
      continue;
    }
    seen.set(rawId, (seen.get(rawId) || 0) + 1);
    const build = audit ? p.audit_release : p.release;
    let buildOk = false;
    if (build === lastValidRelease && build !== null) {
      buildOk = true;
    } else if (typeof build === "string" && release.test(build)) {
      lastValidRelease = build;
      buildOk = true;
    }
    if (!buildOk || (audit ? p.release !== "local" : p.audit_release != null)) {
      out.skipped_events++;
      continue;
    }
    if (sentryExpected(ev, p.action)) {
      const id = rawId.slice(0, 8) + rawId.slice(9, 13) + rawId.slice(14, 18) + rawId.slice(19, 23) + rawId.slice(24);
      failures.set(id, { expected: build, rawId });
    }
  }

  const rows = new Map();
  for (let i = 0; i < sentryRows.length; i++) {
    const row = sentryRows[i];
    const eid = row?.event_id;
    if (!row || typeof row !== "object" || typeof eid !== "string" || eid.length !== 32 || !eventId.test(eid)) {
      out.invalid_rows++;
      continue;
    }
    if (!failures.has(eid)) {
      out.unknown_rows++;
      continue;
    }
    const list = rows.get(eid);
    if (list) list.push(row);
    else rows.set(eid, [row]);
  }

  // Each failure lands in exactly one bucket, so the buckets sum to `failures`.
  for (const [id, { expected, rawId }] of failures) {
    out.failures++;
    const found = rows.get(id);
    if (seen.get(rawId) > 1) out.duplicate_events++;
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
if (isMain(import.meta)) {
  readArgs(null, import.meta);
  try {
    const data = JSON.parse(readFileSync(0,"utf8"));
    if (!Number.isSafeInteger(data.expected) || data.expected < 1 ||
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
