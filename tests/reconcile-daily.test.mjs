import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eventsFor } from "../scripts/qa-matrix.mjs";
import { ADOPTION_SQL } from "../scripts/posthog-scope.mjs";
import { reconcileDaily, reconcileQuery } from "../scripts/qa/reconcile-daily.mjs";

const timestamp = "2026-12-24T15:10:05Z";
const now = "2026-12-24T16:00:00Z";
const old = "2026-12-23T15:10:05Z";
const run = "abc1234567-local";
const events = eventsFor({
  rows: ["passed", "skipped", "blocked"].map(qa_status => ({ tool: "cutout", qa_surface: "web", qa_status })),
  controls: [{ control: "save", observed: true }],
}, "quick", "a".repeat(40), "mac_arm64", run);
const rows = events.map(({ uuid, event, properties }) => ({ uuid, event, timestamp, ...properties }));
const batch = { events, timestamp };
const check = (exported, options, input = batch) => reconcileDaily(input, exported, { now, ...options });
const change = patch => [{ ...rows[0], ...patch }, ...rows.slice(1)];

test("delivery includes failed and skipped outcomes without changing their status", () => {
  const columns = ["uuid", "event", "timestamp", "qa_run", "qa_build", "tool", "qa_surface", "qa_status", "release"];
  const results = rows.map(row => columns.map(key => row[key] ?? null)).reverse();
  for (const input of [{ columns, results }, { fields: columns, rows: results },
    rows.map(row => JSON.stringify(row)).join("\n"), events.map(e => ({ ...e, timestamp }))]) {
    const result = check(input);
    assert.equal(result.ok, true);
    assert.equal(result.matched, 5);
    assert.equal(result.surfaces.web.matched, 3);
    assert.equal(result.mismatches.status, 0);
  }
  assert.equal(events.at(-1).properties.qa_status, "failed");
  assert.match(reconcileQuery(events.map(e => e.uuid)), /events\.uuid IN/);
  assert.ok(reconcileQuery([events[0].uuid]).includes(ADOPTION_SQL));
  assert.throws(() => reconcileQuery(["invalid"]));
});

test("each field and expected build must match independently", () => {
  for (const [key, value] of Object.entries({ event: "other", qa_run: "abcdefghij", tool: "voice",
    qa_surface: "panel", qa_status: "failed", qa_build: "0.5.2" })) {
    const result = check(change({ [key]: value }));
    assert.equal(result.ok, false);
    assert.equal(result.mismatches[key.replace(/^qa_/, "")], 1);
    assert.equal(result.matched, 4);
  }
  assert.equal(check(rows, { expectedBuild: "0.5.2" }).mismatches.expected_build, 5);
});

test("missing, duplicate, unexpected and malformed evidence fails closed", () => {
  const attempted = { submissionByRun: { qa_runs: { quick: { qa_run: run, sent: true } } } };
  const swapped = check(change({ uuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" }), attempted);
  assert.equal(swapped.missing, 1);
  assert.equal(swapped.unknown_rows, 1);
  assert.equal(check(rows.slice(1)).unmatched_unknown, 1);
  assert.equal(check([...rows, rows[0]]).duplicate_rows, 1);
  assert.equal(check(rows, {}, { timestamp, events: [...events, events[0]] }).duplicate_receipts, 1);
  assert.equal(check(rows, {}, { timestamp, events: [...events, {}] }).invalid_receipts, 1);
  assert.equal(check({ columns: ["uuid"], results: [...rows, []] }).invalid_rows, 1);
  assert.throws(() => check({ rows, hasMore: true }), /another page/);
  for (const partial of [events.slice(1), events.slice(0, -1)]) {
    const result = check(partial.map(e => ({ ...e, timestamp })), {}, { timestamp, events: partial });
    assert.equal(result.ok, false);
    assert.equal(result.run_mismatches, 1);
  }
});

test("suppressed diagnostics never count as delivered", () => {
  const disabled = { runMeta: [{ qa_run: run, sent: false }] };
  assert.equal(check([], disabled).disabled_suppressed, 5);
  assert.equal(check([], disabled).matched, 0);
  assert.equal(check(rows, disabled).disabled_delivered, 5);
  assert.equal(check(rows, disabled).ok, false);
  assert.throws(() => check([], disabled, { ...batch, sent: true }), /Conflicting/);
});

test("scope must exclude both receipts and exports even with contradictory flags", () => {
  assert.equal(check(change({ release: "prod", debug: true })).ok, true);
  assert.equal(check(change({ release: "prod", audit_release: "audit" })).ok, true);
  assert.equal(check(change({ release: undefined })).adoption.unverified, 1);
  assert.equal(check(change({ release: "prod", counted_as_adoption: 0 })).adoption.leaked, 1);
  assert.equal(check(change({ counted_as_adoption: 1 })).ok, false);
  const unsafe = structuredClone(batch);
  unsafe.events[0].properties.release = "prod";
  assert.equal(check(rows, {}, unsafe).adoption.leaked, 1);
});

test("receipt, export and event freshness are independent", () => {
  for (const date of [old, "2026-12-24T16:06:00Z", undefined, "invalid"]) {
    assert.equal(check(change({ timestamp: date })).stale, 1);
    assert.equal(check(rows, {}, { events, timestamp: date }).stale, 5);
  }
  assert.equal(check({ checkedAt: old, rows }).ok, false);
  assert.equal(check(change({ timestamp: "2026-12-24 15:10:05 UTC" })).ok, true);
});

test("offline CLI reads scheduled filenames and reports counts only", t => {
  const dir = mkdtempSync(join(tmpdir(), "daily-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const receipt = join(dir, "20261224T151005Z-quick.json");
  const file = join(dir, "rows.json");
  writeFileSync(receipt, JSON.stringify(events));
  const invoke = data => {
    writeFileSync(file, data);
    return spawnSync(process.execPath, ["scripts/qa/reconcile-daily.mjs", "--now", now, "--json",
      "--posthog", file, receipt], { encoding: "utf8" });
  };
  const success = invoke(JSON.stringify(rows));
  assert.equal(success.status, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).matched, 5);
  assert.ok(!success.stdout.includes(run));
  assert.equal(invoke("[]").status, 1);
  assert.equal(invoke("invalid").status, 2);
  assert.equal(readFileSync(receipt, "utf8"), JSON.stringify(events));
});
