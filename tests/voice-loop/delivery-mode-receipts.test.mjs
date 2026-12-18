import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { reconcileSentry } from "../../scripts/analytics/sentry-receipts.mjs";
import { normalizeProperties } from "../../scripts/analytics/export.mjs";
import { forward } from "../../src/worker/observability.js";

// Synthetic sinks only: the transport is stubbed and the DSN and token are placeholders.
const sinks = { SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1",
  POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us" };
const PROD = { ...sinks, RELEASE_SHA: "deadbeef" };
const AUDIT = { ...sinks, PROBE: "audit", RELEASE_SHA: "deadbeef" };

// Run the worker's own delivery and keep the narrow projections each reconciliation reads.
async function deliver(env, events) {
  const posthog = [], sentry = [];
  await forward(env, events, async (url, { body }) => {
    if (url.includes("posthog")) {
      for (const e of JSON.parse(body).batch)
        posthog.push({ uuid: e.uuid, event: e.event, timestamp: "2026-12-14T20:00:00.000Z",
          distinct_id: e.properties.distinct_id, properties: normalizeProperties(e.properties) });
    } else {
      const { event_id, release, environment } = JSON.parse(body.split("\n")[2]);
      sentry.push({ event_id, release, environment });
    }
    return { ok: true, status: 200 };
  });
  return { posthog, sentry };
}

const runEvent = (id, action = "failed") => ({ event: "run_finished", action, tool: "voice", surface: "panel",
  edition: "full", visit: randomUUID(), id, run: randomUUID() });

// The same client event id delivered once by a production worker and once by an audit worker.
async function overlap(prodAction, auditAction) {
  const id = randomUUID();
  return { prod: await deliver(PROD, [runEvent(id, prodAction)]), audit: await deliver(AUDIT, [runEvent(id, auditAction)]) };
}

const clean = { failures: 1, verified: 1, missing: 0, wrong_release: 0, wrong_environment: 0, duplicate_events: 0,
  duplicate_rows: 0, unknown_rows: 0, invalid_rows: 0, skipped_events: 0, ok: true };
const modes = [["production", "prod", "audit"], ["audit", "audit", "prod"]];
const bothOrders = (a, b) => [[...a, ...b], [...b, ...a]];

test("control: each delivery verifies alone in its own environment", async () => {
  const { prod, audit } = await overlap("failed", "failed");
  assert.equal(prod.sentry[0].event_id, audit.sentry[0].event_id);
  assert.deepEqual(prod.sentry[0], { ...audit.sentry[0], environment: "production" });
  assert.deepEqual(reconcileSentry(prod.posthog, prod.sentry), clean);
  assert.deepEqual(reconcileSentry(audit.posthog, audit.sentry, { environment: "audit" }), clean);
});

test("one failure id delivered in both modes is ambiguous in either window, in either order", async () => {
  const d = await overlap("failed", "failed");
  for (const [environment, own, other] of modes)
    for (const events of bothOrders(d[own].posthog, d[other].posthog))
      for (const rows of bothOrders(d[own].sentry, d[other].sentry)) {
        const label = `${environment} ${events[0] === d[own].posthog[0] ? "own" : "other"} copy first`;
        assert.deepEqual(reconcileSentry(events, rows, { environment }), { ...clean, verified: 0,
          duplicate_events: 1, skipped_events: 1, ok: false }, label);
      }
});

test("a receipt from the other mode never answers a failure with the same id", async () => {
  const d = await overlap("failed", "failed");
  for (const [environment, own, other] of modes) {
    const r = reconcileSentry(d[own].posthog, d[other].sentry, { environment });
    assert.deepEqual(r, { ...clean, verified: 0, wrong_environment: 1, ok: false }, environment + " swapped");
    for (const rows of bothOrders(d[own].sentry, d[other].sentry))
      assert.deepEqual(reconcileSentry(d[own].posthog, rows, { environment }),
        { ...clean, verified: 0, duplicate_rows: 1, ok: false }, environment + " both receipts");
  }
});

test("a non-failure copy from the other mode still blocks a failure with the same id", async () => {
  // Production failure shadowed by an audit `ready`, and audit failure shadowed by a production `ready`.
  const cases = [["production", ...Object.values(await overlap("failed", "ready"))],
    ["audit", ...Object.values(await overlap("ready", "failed")).reverse()]];
  for (const [environment, own, other] of cases) {
    assert.equal(other.sentry.length, 0, environment + " shadow sends no receipt");
    for (const events of bothOrders(own.posthog, other.posthog))
      assert.deepEqual(reconcileSentry(events, own.sentry, { environment }), { ...clean, verified: 0,
        duplicate_events: 1, skipped_events: 1, ok: false }, environment);
  }
});

test("a hybrid copy carrying both release markers is rejected by both modes and blocks the id", async () => {
  const d = await overlap("failed", "failed");
  const hybrid = { ...d.prod.posthog[0], properties: { ...d.prod.posthog[0].properties, audit_release: "deadbeef" } };
  for (const [environment, own] of modes)
    for (const events of bothOrders(d[own].posthog, [hybrid]))
      assert.deepEqual(reconcileSentry(events, d[own].sentry, { environment }), { ...clean, verified: 0,
        duplicate_events: 1, skipped_events: 1, ok: false }, environment);
  assert.deepEqual(reconcileSentry([hybrid], d.prod.sentry), { ...clean, failures: 0, verified: 0,
    unknown_rows: 1, skipped_events: 1, ok: false });
});

test("distinct ids across modes only cost the foreign copy, never the own verification", async () => {
  const a = await overlap("failed", "failed"), b = await overlap("failed", "failed");
  for (const [environment, own, other] of modes) {
    const r = reconcileSentry([...a[own].posthog, ...b[other].posthog], [...a[own].sentry, ...b[other].sentry], { environment });
    assert.deepEqual(r, { ...clean, unknown_rows: 1, skipped_events: 1, ok: false }, environment);
  }
});
