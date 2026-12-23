import test from "node:test";
import assert from "node:assert/strict";
import { reconcileSentry } from "../../scripts/analytics/sentry-receipts.mjs";
import { verifyProbe } from "../../scripts/voice/probe.mjs";
import { forward } from "../../src/worker/observability.js";
import { validEvent } from "../../src/worker/event-schema.js";

// Synthetic ids and sinks only. Every id carries letters so a case change is visible.
// The canonical key is the lowercase PostHog uuid; Sentry's key is that uuid without dashes.
const A = "abcdef01-2345-4abc-8def-0123456789ab";
const B = "fedcba98-7654-4cba-9fed-ba9876543210";
const VISIT = "0a1b2c3d-4e5f-4a6b-a7c8-d9e0f1a2b3c4";
const RUN = "1b2c3d4e-5f6a-4b7c-b8d9-e0f1a2b3c4d5";
const hex = (id) => id.replaceAll("-", "");

const failure = (uuid, action = "failed") => ({ uuid, event: "td_run_finished",
  timestamp: "2026-12-14T20:00:00.000Z", distinct_id: VISIT, properties: { action, release: "deadbeef" } });
const row = (event_id, patch = {}) => ({ event_id, release: "deadbeef", environment: "production", ...patch });

// Spellings of the same id that an export could produce, none of them canonical.
const sentryKeys = (id) => ({
  "dashed": id,
  "uppercase": hex(id).toUpperCase(),
  "uppercase dashed": id.toUpperCase(),
  "one letter uppercase": hex(id).replace(/[a-f]/, (c) => c.toUpperCase()),
});
const posthogIds = (id) => ({
  "uppercase": id.toUpperCase(),
  "one letter uppercase": id.replace(/[a-f]/, (c) => c.toUpperCase()),
  "undashed": hex(id),
  "undashed uppercase": hex(id).toUpperCase(),
});

const zero = { failures: 0, verified: 0, missing: 0, wrong_release: 0, wrong_environment: 0, duplicate_events: 0,
  duplicate_rows: 0, unknown_rows: 0, invalid_rows: 0, skipped_events: 0, ok: false };
const buckets = (r) => r.verified + r.missing + r.wrong_release + r.wrong_environment + r.duplicate_events + r.duplicate_rows;
const bothOrders = (a, b) => [[a, b], [b, a]];

test("control: the worker keys Sentry by the lowercase undashed id and the collector refuses other spellings", async () => {
  const sinks = { SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.us.sentry.io/1",
    POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us", RELEASE_SHA: "deadbeef" };
  const event = { event: "run_finished", action: "failed", tool: "voice", surface: "panel", edition: "full",
    visit: VISIT, run: RUN, id: A };
  assert.equal(validEvent(event), true);
  for (const [label, id] of Object.entries(posthogIds(A)))
    assert.equal(validEvent({ ...event, id }), false, label);

  const sentry = [];
  await forward(sinks, [event], async (url, { body }) => {
    if (!url.includes("posthog")) {
      const { event_id, release, environment } = JSON.parse(body.split("\n")[2]);
      sentry.push({ event_id, release, environment });
    }
    return { ok: true, status: 200 };
  });
  assert.deepEqual(sentry, [row(hex(A))]);
  assert.deepEqual(reconcileSentry([failure(A)], sentry), { ...zero, failures: 1, verified: 1, ok: true });
});

test("a Sentry key that differs only in case or hyphens never verifies the failure", () => {
  for (const [label, key] of Object.entries(sentryKeys(A))) {
    assert.notEqual(key, hex(A), label);
    const r = reconcileSentry([failure(A)], [row(key)]);
    assert.deepEqual(r, { ...zero, failures: 1, missing: 1, invalid_rows: 1 }, label);
  }
});

test("a canonical receipt next to a respelled copy is neither a duplicate nor a success", () => {
  for (const [label, key] of Object.entries(sentryKeys(A)))
    for (const rows of bothOrders(row(hex(A)), row(key))) {
      const r = reconcileSentry([failure(A)], rows);
      assert.deepEqual(r, { ...zero, failures: 1, verified: 1, invalid_rows: 1 }, label);
    }
});

test("distinct failures stay distinct when one receipt is respelled", () => {
  for (const [label, key] of Object.entries({ ...sentryKeys(B), "A in uppercase": hex(A).toUpperCase() }))
    for (const rows of bothOrders(row(hex(A)), row(key))) {
      const r = reconcileSentry([failure(A), failure(B, "timeout")], rows);
      assert.deepEqual(r, { ...zero, failures: 2, verified: 1, missing: 1, invalid_rows: 1 }, label);
      assert.equal(buckets(r), r.failures, label);
    }
  // Control: both canonical receipts verify both failures and nothing collapses.
  assert.deepEqual(reconcileSentry([failure(A), failure(B, "timeout")], [row(hex(B)), row(hex(A))]),
    { ...zero, failures: 2, verified: 2, ok: true });
});

test("a PostHog id that differs only in case or hyphens is skipped, never matched to a canonical receipt", () => {
  for (const [label, id] of Object.entries(posthogIds(A))) {
    assert.deepEqual(reconcileSentry([failure(id)], [row(hex(A))]),
      { ...zero, skipped_events: 1, unknown_rows: 1 }, label);
    // A respelled copy of a canonical failure still blocks success, in either order.
    for (const events of bothOrders(failure(A), failure(id, "ready"))) {
      const r = reconcileSentry(events, [row(hex(A))]);
      assert.equal(r.failures, 1, label);
      assert.equal(r.skipped_events, 1, label);
      assert.equal(buckets(r), r.failures, label);
      assert.equal(r.ok, false, label);
    }
  }
});

// The audit probe compares PostHog rows with the manifest and Sentry rows with PostHog.
const steps = [["run_started", "script"], ["run_finished", "ready"], ["playback", "blocked"],
  ["playback", "started"], ["export", "requested"], ["export", "declined"]];
const SHA = "0123456789abcdef0123456789abcdef01234567";
const IDS = Array.from({ length: 6 }, (_, i) => `c0ffee0${i}-babe-4fed-a11c-0123456789ab`);
const manifest = { release: SHA, ids: IDS };
const HEADER = "uuid|event|action|release|audit_release";
const posthog = (ids = IDS, extra = []) => ({ results: [HEADER,
  ...steps.map(([e, a], i) => `${ids[i]}|td_${e}|${a}|local|${SHA}`), ...extra].join("\n") });
const auditRow = (event_id) => ({ event_id, release: SHA, environment: "audit" });
const blocked = IDS[2];

test("the audit probe matches only exact lowercase ids across both vendors", () => {
  const good = verifyProbe(manifest, posthog(), [auditRow(hex(blocked))]);
  assert.equal(good.matched_posthog, 6);
  assert.deepEqual(good.sentry, { ...zero, failures: 1, verified: 1, ok: true });
  assert.equal(good.ok, true);

  for (const i of [0, 2])
    for (const [label, id] of Object.entries(posthogIds(IDS[i]))) {
      const ids = IDS.with(i, id);
      const r = verifyProbe(manifest, posthog(ids), [auditRow(hex(blocked))]);
      assert.equal(r.matched_posthog, 5, `${label} at step ${i}`);
      assert.equal(r.ok, false, `${label} at step ${i}`);
    }

  for (const [label, key] of Object.entries(sentryKeys(blocked))) {
    const alone = verifyProbe(manifest, posthog(), [auditRow(key)]);
    assert.deepEqual(alone.sentry, { ...zero, failures: 1, missing: 1, invalid_rows: 1 }, label);
    assert.equal(alone.ok, false, label);
    for (const rows of bothOrders(auditRow(hex(blocked)), auditRow(key))) {
      const r = verifyProbe(manifest, posthog(), rows);
      assert.deepEqual(r.sentry, { ...zero, failures: 1, verified: 1, invalid_rows: 1 }, label);
      assert.equal(r.ok, false, label);
    }
  }

  // An extra respelled PostHog copy of the failure is not a second match and not a pass.
  for (const [label, id] of Object.entries(posthogIds(blocked))) {
    const r = verifyProbe(manifest, posthog(IDS, [`${id}|td_playback|blocked|local|${SHA}`]), [auditRow(hex(blocked))]);
    assert.equal(r.matched_posthog, 6, label);
    assert.equal(r.ok, false, label);
  }

  for (const [label, ids] of Object.entries({ uppercase: IDS.map((id) => id.toUpperCase()), undashed: IDS.map(hex) }))
    assert.throws(() => verifyProbe({ release: SHA, ids }, posthog(ids), [auditRow(hex(blocked))]),
      /Invalid probe manifest/, label);
});
