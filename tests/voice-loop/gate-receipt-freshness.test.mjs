import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkSummary } from "../../scripts/voice/qa.mjs";
import { gate, main, requiredPasses, MAX_AGE_HOURS } from "../../scripts/voice/gate.mjs";

// Receipt freshness only: synthetic receipts, an injected clock and injected Git state.
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2026-12-14T20:00:00Z");
const MODES = ["quick", "sweep", "bench"];
const pages = Array.from({ length: 100 }, (_, i) => ({ ttfb: 8 + (i % 5), dom: 60 + i, load: 90 + i, fcp: 70 + i, ready: 140 + i, interactive: 150 + i }));
const plays = Array.from({ length: 21 }, (_, i) => ({ ms: 420 + 10 * i, generation: 300 + 5 * i, compute: 210 + 3 * i, warm: i > 0 }));

function receipt(mode, patch = {}) {
  const required = requiredPasses(mode);
  return {
    mode, commit: HEAD, dirty: false, started: "2026-12-14T18:00:00.000Z", local: true,
    cached_weights_configured: true, passed: required, required,
    signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked",
    ...(mode === "bench" ? { latency: benchmarkSummary(pages, plays) } : {}),
    ...patch,
  };
}
const path = mode => `dist/qa/voice-${mode}.json`;
const files = (patches = {}) => MODES.map(mode => ({ path: path(mode), text: JSON.stringify(receipt(mode, patches[mode])) }));
// The same start time on all three receipts.
const allStarted = started => files(Object.fromEntries(MODES.map(m => [m, { started }])));
const check = (fs, opts = {}) => gate(fs, { head: HEAD, cleanTree: true, now: NOW, ...opts });
const show = r => r.problems.join("\n") || "(no problems)";

function cli(argv, fs, now = NOW) {
  const reads = Object.fromEntries(fs.map(f => [f.path, f.text]));
  const out = [], err = [];
  const code = main(argv, {
    git: () => ({ head: HEAD, cleanTree: true }), read: p => reads[p], now,
    log: s => out.push(s), error: s => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("the default TTL is 24 h, inclusive at the boundary, and fails 1 ms later", () => {
  assert.equal(MAX_AGE_HOURS, 24);
  const edge = check(allStarted("2026-12-13T20:00:00.000Z"));
  assert.equal(edge.ok, true, show(edge));
  assert.match(edge.summary[0], /started 2026-12-13T20:00:00\.000Z \(24\.0 h ago\)/);

  const stale = check(files({ quick: { started: "2026-12-13T19:59:59.999Z" } }));
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.problems, [
    "dist/qa/voice-quick.json (quick): started 24.0 h ago, older than 24 h. Rerun: npm run qa:voice -- --quick",
  ]);
  const ancient = check(files({ bench: { started: "1970-01-01T00:00:00.000Z" } }));
  assert.match(show(ancient), /bench\): started 499244\.0 h ago, older than 24 h\. Rerun: npm run qa:voice -- --bench$/);
});

test("a custom window moves the TTL edge, through gate and through the CLI clock", () => {
  const edge = allStarted("2026-12-14T19:30:00.000Z");
  const past = allStarted("2026-12-14T19:29:59.999Z");
  assert.equal(check(edge, { maxAgeHours: 0.5 }).ok, true);
  const r = check(past, { maxAgeHours: 0.5 });
  assert.equal(r.problems.length, 3, show(r));
  for (const p of r.problems) assert.match(p, /\): started 0\.5 h ago, older than 0\.5 h\. Rerun: /);

  const argv = fs => [fs.map(f => f.path), "--max-age-hours", "0.5"].flat();
  assert.equal(cli(argv(edge), edge).code, 0);
  const failed = cli(argv(past), past);
  assert.equal(failed.code, 1);
  assert.match(failed.err, /^Voice gate failed for 0123456: 3 problems\./);
  // The CLI must judge against the injected clock, not the wall clock.
  assert.equal(cli(argv(edge), edge, NOW + 1).code, 1, "1 ms after the edge fails");

  const day = allStarted("2026-12-13T20:00:00.000Z");
  assert.equal(cli(day.map(f => f.path), day).code, 0, "default window applies when no flag is given");
  assert.equal(cli(day.map(f => f.path), day, NOW + 1).code, 1);
});

test("future starts get 5 min of clock skew, never widened by the TTL window", () => {
  const skew = check(files({ bench: { started: "2026-12-14T20:05:00.000Z" } }));
  assert.equal(skew.ok, true, show(skew));
  assert.match(skew.summary[2], /^bench .*started 2026-12-14T20:05:00\.000Z \(0\.0 h ago\)/, "summary never shows a negative age");

  for (const maxAgeHours of [24, 1e6]) {
    const r = check(files({ bench: { started: "2026-12-14T20:05:00.001Z" } }), { maxAgeHours });
    assert.deepEqual(r.problems, [
      "dist/qa/voice-bench.json (bench): starts in the future (2026-12-14T20:05:00.001Z); check the clock or the file",
    ], `window ${maxAgeHours} h`);
  }
  const far = check(files({ sweep: { started: "2126-12-14T20:00:00.000Z" } }));
  assert.deepEqual(far.problems, ["dist/qa/voice-sweep.json (sweep): starts in the future (2126-12-14T20:00:00.000Z); check the clock or the file"]);
  assert.doesNotMatch(show(far), /h ago|older than| -[\d.]+ h/, "a future receipt is not also reported as stale or with a negative age");
});

test("UTC offsets are honored: a later-looking wall clock can be fresh and an earlier one future", () => {
  // 21:30+02:00 is 19:30Z, 30 min ago. 16:00-05:00 is 21:00Z, an hour ahead.
  const east = check(files({ quick: { started: "2026-12-14T21:30:00.000+02:00" } }));
  assert.equal(east.ok, true, show(east));
  const west = check(files({ quick: { started: "2026-12-14T16:00:00.000-05:00" } }));
  assert.deepEqual(west.problems, [
    "dist/qa/voice-quick.json (quick): starts in the future (2026-12-14T16:00:00.000-05:00); check the clock or the file",
  ]);
  // 21:00+01:00 on the 13th is 20:00Z, exactly 24 h. One minute earlier is stale.
  assert.equal(check(allStarted("2026-12-13T21:00:00+01:00")).ok, true);
  assert.match(show(check(files({ sweep: { started: "2026-12-13T20:59:00+01:00" } }))), /sweep\): started 24\.0 h ago, older than 24 h/);
});

test("stale and future receipts in one run are each reported once against their own file", () => {
  const r = check(files({ quick: { started: "2026-12-13T08:00:00.000Z" }, bench: { started: "2026-12-14T23:00:00.000Z" } }));
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, [
    "dist/qa/voice-quick.json (quick): started 36.0 h ago, older than 24 h. Rerun: npm run qa:voice -- --quick",
    "dist/qa/voice-bench.json (bench): starts in the future (2026-12-14T23:00:00.000Z); check the clock or the file",
  ]);
  const both = cli(MODES.map(path), files({ quick: { started: "2026-12-13T08:00:00.000Z" }, bench: { started: "2026-12-14T23:00:00.000Z" } }));
  assert.equal(both.code, 1);
  assert.match(both.err, /2 problems\.\n  - dist\/qa\/voice-quick\.json \(quick\): started 36\.0 h ago.*\n  - dist\/qa\/voice-bench\.json \(bench\): starts in the future/);
  assert.equal(both.out, "");
});

// scripts/voice/qa.mjs writes UTC with Z, so either reading it as UTC or rejecting it would be consistent.
test("the verdict on a start time does not depend on the checker's time zone", () => {
  const saved = process.env.TZ;
  try {
    for (const started of ["2026-12-14T19:00:00", "Dec 14 2026 19:00"]) {
      const verdicts = {};
      for (const zone of ["UTC", "America/New_York", "Pacific/Kiritimati"]) {
        process.env.TZ = zone;
        verdicts[zone] = check(files({ quick: { started } })).ok;
      }
      assert.equal(new Set(Object.values(verdicts)).size, 1,
        `"${started}" gets different verdicts by zone: ${JSON.stringify(verdicts)}`);
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
});

test("an impossible calendar date is not a valid start time", () => {
  // Each start is 18 h before `now` once rolled over: 2026-02-29 -> Mar 1, 2026-04-31 -> May 1.
  for (const [started, now] of [["2026-02-29T18:00:00.000Z", "2026-03-02T12:00:00Z"], ["2026-04-31T18:00:00.000Z", "2026-05-02T12:00:00Z"]]) {
    const r = check(allStarted(started), { now: Date.parse(now) });
    assert.match(show(r), /sweep\): has no valid start time\. Rerun: npm run qa:voice$/m, `${started} at ${now} gave: ${show(r)}`);
  }
});
