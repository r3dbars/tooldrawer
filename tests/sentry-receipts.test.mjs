import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { reconcileSentry, sentryExpected } from "../scripts/analytics/sentry-receipts.mjs";
import { normalizeProperties } from "../scripts/analytics/export.mjs";
import { forward } from "../src/worker/observability.js";
import { eventSchema } from "../src/worker/event-schema.js";

const dsn = "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1";

// Run the worker's own delivery with a stub transport and keep what each sink received.
async function deliver(env, events) {
  const posthog = [], sentry = [];
  await forward(env, events, async (url, { body }) => {
    if (url.includes("posthog")) {
      for (const e of JSON.parse(body).batch)
        posthog.push({ uuid:e.uuid, event:e.event, timestamp:"2026-12-01T00:00:00.000Z",
          distinct_id:e.properties.distinct_id, properties:normalizeProperties(e.properties) });
    } else {
      const { event_id, release, environment } = JSON.parse(body.split("\n")[2]);
      sentry.push({ event_id, release, environment });
    }
    return { ok:true, status:200 };
  });
  return { posthog, sentry };
}

const everyAction = () => Object.entries(eventSchema.actions).flatMap(([event, actions]) =>
  actions.map(action => ({ event, action, tool:"voice", surface:"panel", edition:"full",
    visit:randomUUID(), id:randomUUID(), run:randomUUID() })));

const failure = (release = "deadbeef", action = "failed") => ({ uuid:randomUUID(), event:"td_run_finished",
  timestamp:"2026-12-01T00:00:00.000Z", distinct_id:randomUUID(), properties:{ action, release, tool:"voice" } });
const receipt = (e, patch = {}) => ({ event_id:e.uuid.replaceAll("-", ""), release:e.properties.release,
  environment:"production", ...patch });

test("the predicate matches every report the worker sends to Sentry", async () => {
  const events = everyAction();
  const env = { RELEASE_SHA:"deadbeef", SENTRY_DSN:dsn, POSTHOG_PROJECT_TOKEN:"phc_test", POSTHOG_REGION:"us" };
  const { posthog, sentry } = await deliver(env, events);
  const sent = new Set(sentry.map(r => r.event_id));
  assert.equal(posthog.length, events.length);
  for (const e of posthog)
    assert.equal(sentryExpected(e.event, e.properties.action), sent.has(e.uuid.replaceAll("-", "")), e.event + " " + e.properties.action);
  assert.ok(sentry.length > 10);
  assert.deepEqual(reconcileSentry(posthog, sentry), {
    failures:sentry.length, verified:sentry.length, missing:0, wrong_release:0, wrong_environment:0,
    duplicate_events:0, duplicate_rows:0, unknown_rows:0, invalid_rows:0, skipped_events:0, ok:true,
  });
  assert.equal(sentryExpected("$mcp_tool_call", "failed"), false);
});

test("audit and local deliveries never verify production failures", async () => {
  for (const env of [{ PROBE:"audit", RELEASE_SHA:"deadbeef" }, {}]) {
    const { posthog, sentry } = await deliver({ ...env, SENTRY_DSN:dsn, POSTHOG_PROJECT_TOKEN:"phc_test", POSTHOG_REGION:"us" },
      [{ event:"issue", action:"runtime", tool:"voice", surface:"panel", edition:"full", visit:randomUUID(), id:randomUUID() }]);
    assert.equal(sentry.length, 1);
    assert.notEqual(sentry[0].environment, "production");
    const r = reconcileSentry(posthog, sentry);
    assert.equal(r.verified, 0);
    assert.equal(r.skipped_events, 1);
    assert.equal(r.unknown_rows, 1);
    assert.equal(r.ok, false);
  }
});

test("each discrepancy fails closed into exactly one count", () => {
  const ok = failure(), release = failure(), environment = failure(), missing = failure(), rows = failure(),
    twice = failure(), healthy = { ...failure(), properties:{ action:"ready", release:"deadbeef" } };
  const events = [ok, release, environment, missing, rows, twice, { ...twice }, healthy,
    { uuid:randomUUID(), event:"$mcp_tool_call", timestamp:ok.timestamp, distinct_id:ok.distinct_id,
      properties:{ $mcp_is_error:true, outcome:"error", release:"deadbeef" } }];
  const sentryRows = [
    receipt(ok),
    receipt(release, { release:"cafef00d" }),
    receipt(environment, { environment:"development" }),
    receipt(rows), receipt(rows),
    receipt(twice),
    receipt(healthy),
    receipt(failure()),
    { ...receipt(ok), event_id:ok.uuid },
    { ...receipt(ok), event_id:ok.uuid.replaceAll("-", "").toUpperCase() },
    null,
  ];
  const r = reconcileSentry(events, sentryRows);
  assert.deepEqual(r, {
    failures:6, verified:1, missing:1, wrong_release:1, wrong_environment:1,
    duplicate_events:1, duplicate_rows:1, unknown_rows:2, invalid_rows:3, skipped_events:0, ok:false,
  });
  assert.equal(r.failures, r.verified + r.missing + r.wrong_release + r.wrong_environment + r.duplicate_events + r.duplicate_rows);
  assert.doesNotMatch(JSON.stringify(r), /[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}|deadbeef|cafef00d/);
});

test("a duplicate id across event types blocks verification", () => {
  const e = failure();
  const r = reconcileSentry([e, { ...e, event:"td_feedback", properties:{ action:"helpful", release:"deadbeef" } }], [receipt(e)]);
  assert.equal(r.duplicate_events, 1);
  assert.equal(r.verified, 0);
  assert.equal(r.ok, false);
});

test("unverifiable input is counted and empty windows are not ok", () => {
  const audit = failure("deadbeef", "timeout");
  audit.properties.audit_release = "deadbeef";
  const local = failure("local", "blocked");
  const badId = { ...failure(), uuid:"not-a-uuid" };
  const r = reconcileSentry([audit, local, badId, null, { event:"td_issue" }], []);
  assert.equal(r.skipped_events, 5);
  assert.equal(r.failures, 0);
  assert.equal(r.ok, false);
  assert.equal(reconcileSentry([], []).ok, false);
  assert.throws(() => reconcileSentry({ results:[] }, []));
  assert.throws(() => reconcileSentry([], undefined));
});

test("audit reconciliation checks the exact environment, release and action for every row", () => {
  const e = failure("local");
  e.properties.audit_release = "deadbeef";
  const rows = [receipt(e, {release:"deadbeef", environment:"audit"})];
  const verify = events => reconcileSentry(events, rows, {environment:"audit"}).ok;
  assert.equal(verify([e]), true);
  for (const bad of [{...e, uuid:e.uuid.toUpperCase()}, {...e, event:"TD_run_finished"},
    ...[undefined, null, "FAILED"].map(action => ({...e, properties:{...e.properties,action}}))])
    assert.equal(verify([e, bad]), false);
});
