import test from "node:test";
import assert from "node:assert/strict";
import { benchmarkSummary } from "../../scripts/voice/qa.mjs";
import { gate, checkLatency, requiredPasses } from "../../scripts/voice/gate.mjs";

// Offline: receipts are built in memory and passed to the gate as JSON text.
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const NOW = Date.parse("2026-12-14T20:00:00Z");

// Synthetic samples shaped like the benchmark's attachments: 100 page loads and 21 plays,
// the first one not warm. Warm play times are distinct, so p95 < p99 = max for 20 samples.
const pages = Array.from({ length: 100 }, (_, i) => ({
  ttfb: 5 + ((i * 7) % 13), dom: 50 + i, load: 80 + 2 * i, fcp: 60 + i, ready: 130 + 3 * i, interactive: 140 + 3 * i,
}));
const plays = Array.from({ length: 21 }, (_, i) => ({
  ms: 400 + ((i * 37) % 210), generation: 280 + 4 * i, compute: 200 + 2 * i, warm: i > 0,
}));
const summary = () => benchmarkSummary(pages, plays);

function receipt(mode, extra = {}) {
  const required = requiredPasses(mode);
  return {
    mode, commit: HEAD, dirty: false, started: "2026-12-14T19:00:00.000Z", local: true,
    cached_weights_configured: false, passed: required, required,
    signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked", ...extra,
  };
}
// Runs the whole gate, so values go through the same JSON.parse a saved receipt does.
function gateWith(latency) {
  const files = [receipt("quick"), receipt("sweep"), receipt("bench", { latency })]
    .map(r => ({ path: `dist/qa/voice-${r.mode}.json`, text: JSON.stringify(r) }));
  return gate(files, { head: HEAD, cleanTree: true, now: NOW });
}
// Latency problems the gate reports for a summary edited by fn.
function problemsAfter(fn) {
  const l = summary();
  fn(l);
  const result = gateWith(l);
  assert.equal(result.ok, false, "gate passed a broken latency summary");
  return result.problems;
}
function flags(fn, pattern) {
  const problems = problemsAfter(fn);
  assert.ok(problems.some(p => p.startsWith("dist/qa/voice-bench.json (bench): latency: ") && pattern.test(p)),
    `expected ${pattern} in:\n${problems.join("\n")}`);
}

test("a real benchmark summary passes, including tied samples and the single not-warm play", () => {
  const good = summary();
  assert.equal(good.not_warm.ms.n, 1);
  assert.ok(good.navigation.ready.p99 < good.navigation.ready.max, "100 samples keep p99 below max");
  const passed = gateWith(good);
  assert.deepEqual(passed.problems, []);
  assert.equal(passed.ok, true);
  assert.match(passed.summary.join("\n"), /ready p50 277 \/ p95 412 ms, warm play p50 /);

  const flatPages = pages.map(() => ({ ttfb: 9, dom: 50, load: 80, fcp: 60, ready: 200, interactive: 210 }));
  const flatPlays = plays.map(p => ({ ms: 500, generation: 300, compute: 200, warm: p.warm }));
  const tied = benchmarkSummary(flatPages, flatPlays);
  assert.deepEqual(checkLatency(tied), []);
  assert.equal(gateWith(tied).ok, true);
});

test("missing timing fields are each named", () => {
  const nav = problemsAfter(l => { delete l.navigation; });
  for (const k of ["ttfb", "dom", "load", "fcp", "ready", "interactive"])
    assert.ok(nav.includes(`dist/qa/voice-bench.json (bench): latency: navigation.${k} is missing`), `navigation.${k}:\n${nav.join("\n")}`);
  flags(l => { delete l.warm.compute; }, /warm\.compute is missing$/);
  flags(l => { delete l.warm.ms; }, /warm\.ms has no sample count/);
  flags(l => { delete l.not_warm; }, /latency\.not_warm must be null or a summary/);
  flags(l => { delete l.navigation.ttfb.p95; }, /navigation\.ttfb p95 must be 0–600000 ms/);
  flags(l => { delete l.navigation.load.n; }, /navigation\.load has undefined samples; the benchmark records 100/);
  flags(l => { delete l.warm.generation.p99_is_max; }, /warm\.generation p99_is_max must be true for 20 samples/);
  flags(l => { delete l.unit; }, /latency unit is undefined, not "ms"/);
  flags(l => { delete l.method; }, /latency method is undefined, not "nearest rank"/);
});

test("malformed timing values fail after a JSON round trip", () => {
  flags(l => { l.navigation.dom.p50 = "110"; }, /navigation\.dom p50 must be 0–600000 ms/);
  flags(l => { l.warm.ms.p90 = NaN; }, /warm\.ms p90 must be 0–600000 ms/);
  flags(l => { l.warm.generation.max = Infinity; }, /warm\.generation max must be 0–600000 ms/);
  flags(l => { l.not_warm.compute.p50 = -3; }, /not_warm\.compute p50 must be 0–600000 ms/);
  flags(l => { l.navigation.fcp.n = "100"; }, /navigation\.fcp has 100 samples; the benchmark records 100/);
  flags(l => { l.navigation.ready.p99_is_max = "false"; }, /navigation\.ready p99_is_max must be false for 100 samples/);
  flags(l => { l.warm.ms.n = 20.5; }, /warm\.ms has no sample count/);
  flags(l => { l.warm.compute = [1, 2, 3]; }, /warm\.compute is missing$/);
  flags(l => { l.navigation = []; }, /navigation\.ready is missing/);
  const asArray = gateWith([summary()]);
  assert.equal(asArray.ok, false);
  assert.ok(asArray.problems.includes("dist/qa/voice-bench.json (bench): latency: has no latency summary"), asArray.problems.join("\n"));
});

test("out-of-order percentiles fail", () => {
  flags(l => { l.warm.generation.p95 = l.warm.generation.p90 - 1; }, /warm\.generation p95 \([\d.]+ ms\) is below p90/);
  flags(l => { l.navigation.ready.max = l.navigation.ready.p99 - 0.5; }, /navigation\.ready max \([\d.]+ ms\) is below p99/);
  flags(l => { l.warm.ms.p99 = l.warm.ms.max + 1; }, /warm\.ms max \([\d.]+ ms\) is below p99/);
});

// Nearest rank puts p99 on the largest sample whenever there are fewer than 100 samples, which
// is what p99_is_max records. A summary that sets the flag but reports p99 below max is wrong.
test("with fewer than 100 samples p99 must equal max, as p99_is_max says", () => {
  const good = summary();
  assert.equal(good.warm.ms.p99_is_max, true);
  assert.ok(good.warm.ms.p95 < good.warm.ms.max);
  flags(l => { l.warm.ms.p99 = l.warm.ms.p95; }, /warm\.ms p99 .*\bmax\b/);
});

// The benchmark records one not-warm play, and nearest rank over one sample gives that sample
// at every rank. A spread of ranks over n = 1 is not a nearest-rank summary.
test("a one-sample group has the same value at every rank", () => {
  const good = summary();
  const { n, p50, p90, p95, p99, max } = good.not_warm.ms;
  assert.deepEqual({ n, p50, p90, p95, p99, max }, { n: 1, p50: 400, p90: 400, p95: 400, p99: 400, max: 400 });
  flags(l => { Object.assign(l.not_warm.ms, { p50: 350, p90: 380, p95: 390 }); }, /not_warm\.ms p(50|90|95)\b/);
});
