import test from "node:test";
import assert from "node:assert/strict";
import { scoreRuns } from "../../scripts/analytics/runs.mjs";

// Synthetic Read Aloud run events, shaped like the exported analytics rows.
let n = 0;
const id = () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, "0")}`;
const at = (s) => new Date(Date.UTC(2026, 11, 1, 0, 0, s)).toISOString();
const event = (name, visit, run, t, props) => ({
  event: name,
  uuid: id(),
  timestamp: at(t),
  distinct_id: visit,
  properties: { tool: "voice", surface: "web", run, distinct_id: visit, ...props },
});
const start = (visit, run, t, props = {}) => event("td_run_started", visit, run, t, { action: "script", ...props });
const end = (visit, run, t, action, props = {}) => event("td_run_finished", visit, run, t, { action, ...props });
const pick = (result) => {
  const row = result.rows.find((r) => r.tool === "voice" && r.surface === "web");
  assert.ok(row, "voice/web row is scored");
  const { starts, ready, failed, unknown, retries, recovered } = row;
  return { starts, ready, failed, unknown, retries, recovered };
};

// One visit retries the same text three times, each retry citing the run before it, and
// only the last retry succeeds, long after the others. The success arrives last.
const a = id();
const [r1, r2, r3, r4] = [id(), id(), id(), id()];
const chainHead = [
  start(a, r1, 0), end(a, r1, 1, "failed"),
  start(a, r2, 2, { retry: true, retry_of: r1 }), end(a, r2, 3, "failed"),
  start(a, r3, 4, { retry: true, retry_of: r2 }), end(a, r3, 5, "timeout"),
  start(a, r4, 6, { retry: true, retry_of: r3 }),
];
const lateSuccess = end(a, r4, 40, "ready", { ms: 34000 });

// Another visit fails once and then replays the job twice without asking for a retry.
// The second replay carries a stale retry_of but no retry flag, so it is not explicit.
const b = id();
const [r5, r6, r7] = [id(), id(), id()];
const replays = [
  start(b, r5, 7), end(b, r5, 8, "failed"),
  start(b, r6, 9), end(b, r6, 10, "ready", { ms: 800 }),
  start(b, r7, 11, { retry: false, retry_of: r5 }), end(b, r7, 12, "ready", { ms: 900 }),
];

const chain = [...chainHead, lateSuccess];
const all = [...chainHead, ...replays, lateSuccess];

test("an explicit retry chain with one late success recovers exactly one failure", () => {
  assert.deepEqual(pick(scoreRuns(chain)), { starts: 4, ready: 1, failed: 3, unknown: 0, retries: 3, recovered: 1 });

  // Without its success the chain recovers nothing and the last retry stays unknown.
  assert.deepEqual(pick(scoreRuns(chainHead)), { starts: 4, ready: 0, failed: 3, unknown: 1, retries: 3, recovered: 0 });
});

test("independent replays after a failure count as neither retries nor recoveries", () => {
  assert.deepEqual(pick(scoreRuns(replays)), { starts: 3, ready: 2, failed: 1, unknown: 0, retries: 0, recovered: 0 });

  // Mixed into the same row, they add starts and outcomes but leave the chain's link alone.
  const mixed = scoreRuns(all);
  assert.deepEqual(pick(mixed), { starts: 7, ready: 3, failed: 4, unknown: 0, retries: 3, recovered: 1 });
  assert.deepEqual(mixed.excluded, { invalid: 0, duplicate_events: 0, conflicting_events: 0, orphan_endings: 0, ambiguous_runs: 0 });
});

test("replaying the same export scores identically regardless of order or redelivery", () => {
  const first = scoreRuns(all);
  // Separate calls share no state.
  assert.deepEqual(scoreRuns(structuredClone(all)), first);
  assert.deepEqual(scoreRuns(all), first);
  // Delivery order does not decide the retry link.
  assert.deepEqual(scoreRuns([...all].reverse()), first);
  assert.deepEqual(scoreRuns([lateSuccess, ...replays, ...chainHead]), first);
  // Every event delivered twice is deduplicated by uuid and changes no row.
  const twice = scoreRuns([...all, ...all]);
  assert.deepEqual(twice.rows, first.rows);
  assert.equal(twice.excluded.duplicate_events, all.length);
});
