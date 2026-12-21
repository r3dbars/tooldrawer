import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { score, appendScores } from "../scripts/loop/contracts.mjs";
import { BUDGETS, budgetFor, budgetTolerance, validateBudgets } from "../scripts/loop/budgets.mjs";
import { compareScores, groupScores, main, median, robustSigma, resolveRef } from "../scripts/loop/score-cli.mjs";

const BASE = "a".repeat(40), HEAD = "b".repeat(40);
const mk = (commit, { dirty = false, at = "2026-12-18T00:00:00Z", ...o } = {}) =>
  score({ check: "bench.transcribe", metric: "wer_clean", unit: "ratio", better: "lower", host: "ci-mac", git: { commit, dirty }, at, ...o });
const many = (commit, values, o) => values.map((value, i) => mk(commit, { value, at: `2026-12-18T00:00:0${i}Z`, ...o }));
const row = (result, metric) => result.rows.find(r => r.metric === metric);
const only = (base, head) => compareScores(base, head).rows[0];

test("median and robust spread", () => {
  assert.equal(median([]), null);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(robustSigma([5]), null);
  assert.equal(robustSigma([7, 7, 7]), 0);
  // One wild repeat does not widen the spread much.
  assert.ok(Math.abs(robustSigma([100, 101, 150]) - 1.4826) < 1e-9);
});

test("single records use the budget: within, improved, regressed", () => {
  // Transcribe WER budget is 1 point either way.
  assert.equal(only([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.059 })]).status, "unchanged");
  assert.equal(only([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.03 })]).status, "improved");
  const r = only([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.07 })]);
  assert.equal(r.status, "regressed");
  assert.ok(Math.abs(r.delta - 0.02) < 1e-12);
  assert.equal(r.tolerance, 0.01);
  // Exactly at the budget edge is unchanged despite float error (0.04 - 0.03 > 0.01 in binary).
  assert.equal(only([mk(BASE, { value: 0.03 })], [mk(HEAD, { value: 0.04 })]).status, "unchanged");
});

test("higher-is-better and relative cost budgets", () => {
  const top = (commit, value) => mk(commit, { check: "discovery", metric: "top1_rate", value, better: "higher" });
  // No budget for discovery: any drop is a regression, any gain an improvement.
  assert.equal(only([top(BASE, 0.93)], [top(HEAD, 0.92)]).status, "regressed");
  assert.equal(only([top(BASE, 0.93)], [top(HEAD, 0.95)]).status, "improved");
  assert.equal(only([top(BASE, 0.93)], [top(HEAD, 0.93)]).status, "unchanged");
  const ms = (commit, value) => mk(commit, { check: "bench.mcp", metric: "p95_ms", unit: "ms", value });
  const tenPct = [{ unit: "ms", rel: 0.1, gate: "drift", why: "10%" }];
  const rel = (b, h) => compareScores([ms(BASE, b)], [ms(HEAD, h)], { budgets: tenPct }).rows[0];
  assert.equal(rel(100, 109).status, "unchanged"); // within 10%
  assert.equal(rel(100, 111).status, "regressed");
  assert.equal(rel(100, 80).status, "improved");
});

test("repeats use the median and a spread-based tolerance", () => {
  const ms = (commit, values) => many(commit, values, { check: "bench.mcp", metric: "ready_ms", unit: "ms" });
  // Noisy repeats: medians 100 and 125, spread wide enough to call it noise (10% budget alone would not).
  const noisy = compareScores(ms(BASE, [80, 100, 120]), ms(HEAD, [105, 125, 145]), { budgets: [{ unit: "ms", rel: 0.1, gate: "drift", why: "10%" }] }).rows[0];
  assert.equal(noisy.base, 100);
  assert.equal(noisy.head, 125);
  assert.equal(noisy.status, "unchanged");
  assert.equal(noisy.reason, "within noise");
  assert.ok(noisy.tolerance > 25);
  assert.equal(noisy.n_base, 3);
  // Tight repeats with a clear shift regress (with a 10% budget; the measured timing budgets are wider).
  assert.equal(compareScores(ms(BASE, [100, 101, 99]), ms(HEAD, [130, 131, 129]), { budgets: [{ unit: "ms", rel: 0.1, gate: "drift", why: "10%" }] }).rows[0].status, "regressed");
  // One outlier repeat does not move the median.
  assert.equal(only(ms(BASE, [100, 100, 100]), ms(HEAD, [100, 100, 900])).status, "unchanged");
  // Deterministic repeats fall back to the budget instead of zero tolerance.
  const det = only(many(BASE, [0.05, 0.05]), many(HEAD, [0.055, 0.055]));
  assert.equal(det.status, "unchanged");
  assert.equal(det.tolerance, 0.01);
  assert.equal(det.reason, "within budget");
  // Repeats on one side only still give a spread.
  assert.equal(only(ms(BASE, [80, 100, 120]), ms(HEAD, [125])).status, "unchanged");
});

test("a missing head value fails: key gone or not measured", () => {
  const base = [mk(BASE, { value: 0.05 }), mk(BASE, { metric: "wer_0db", value: 0.2 })];
  const gone = compareScores(base, [mk(HEAD, { value: 0.05 })]);
  assert.equal(row(gone, "wer_0db").status, "missing");
  assert.equal(row(gone, "wer_0db").head, null);
  assert.equal(gone.verdict, "revert");
  assert.equal(gone.rows[0].status, "missing", "failures sort first");
  const skipped = compareScores(base, [mk(HEAD, { value: 0.05 }), mk(HEAD, { metric: "wer_0db", value: null })]);
  assert.equal(row(skipped, "wer_0db").status, "missing");
  assert.equal(row(skipped, "wer_0db").reason, "not measured at head");
  // Neither side measured: not a regression introduced by head.
  assert.equal(only([mk(BASE, { value: null })], [mk(HEAD, { value: null })]).status, "unchanged");
  // Head reports a failed check with no value.
  assert.equal(only([mk(BASE, { value: null })], [mk(HEAD, { value: null, threshold: { op: "<=", value: 0.1 } })]).status, "unchanged");
});

test("new keys pass unless they fail their own threshold", () => {
  const r = compareScores([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.05 }), mk(HEAD, { metric: "wer_10db", value: 0.1 })]);
  assert.equal(row(r, "wer_10db").status, "new");
  assert.equal(r.verdict, "keep");
  const bad = compareScores([], [mk(HEAD, { check: "discovery", metric: "top1_rate", value: 0.8, better: "higher", threshold: { op: ">=", value: 0.9 } })]);
  assert.equal(bad.rows[0].status, "regressed");
  assert.equal(bad.verdict, "revert");
  // First measured value after a skip at base.
  assert.equal(only([mk(BASE, { value: null })], [mk(HEAD, { value: 0.04 })]).status, "new");
});

test("a head that fails its threshold regresses even when it improved and the base failed too", () => {
  const t = { op: ">=", value: 0.9 };
  const top = (commit, value) => mk(commit, { check: "discovery", metric: "top1_rate", value, better: "higher", threshold: t });
  const r = only([top(BASE, 0.8)], [top(HEAD, 0.85)]);
  assert.equal(r.status, "regressed");
  assert.match(r.reason, /fails threshold >= 0.9 \(base failed too\)/);
  assert.equal(only([top(BASE, 0.8)], [top(HEAD, 0.91)]).status, "improved");
  // The threshold is judged on the median of repeats, not each repeat.
  assert.equal(only([top(BASE, 0.91)], many(HEAD, [0.89, 0.92, 0.93], { check: "discovery", metric: "top1_rate", better: "higher", threshold: t })).status, "unchanged");
  // A failing verdict without a threshold still fails.
  const raw = { ...mk(HEAD, { check: "voice-gate", metric: "passed", unit: "bool", value: 0 }), verdict: "fail" };
  assert.equal(only([mk(BASE, { check: "voice-gate", metric: "passed", unit: "bool", value: 0 })], [raw]).status, "regressed");
});

test("budget limits from the swap gates apply to the head on its own", () => {
  const iou = (commit, value) => mk(commit, { check: "bench.cutout", metric: "iou", value, better: "higher" });
  const r = only([iou(BASE, 0.93)], [iou(HEAD, 0.94)]);
  assert.equal(r.status, "regressed");
  assert.match(r.reason, /fails budget >= 0.95/);
  assert.equal(only([iou(BASE, 0.96)], [iou(HEAD, 0.955)]).status, "unchanged");
  const gain = (commit, value) => mk(commit, { check: "bench.cleanup", metric: "aligned_gain_db_0db", unit: "db", value, better: "higher" });
  assert.equal(only([gain(BASE, 5)], [gain(HEAD, 4.2)]).status, "unchanged"); // within 1 dB
  assert.equal(only([gain(BASE, 5)], [gain(HEAD, 3.5)]).status, "regressed");
  assert.equal(only([gain(BASE, 0.5)], [gain(HEAD, -0.2)]).status, "regressed"); // within 1 dB but not positive
});

test("metrics without a direction report a change without failing", () => {
  const c = (commit, value) => mk(commit, { check: "catalog", metric: "tool_count", unit: "count", better: "none", value });
  const r = compareScores([c(BASE, 40)], [c(HEAD, 41)]);
  assert.equal(r.rows[0].status, "changed");
  assert.equal(r.verdict, "keep");
});

test("records that disagree on unit or direction are bad input", () => {
  assert.throws(() => groupScores([mk(BASE, { value: 1 }), mk(BASE, { value: 1, unit: "count" })]), /disagree/);
  assert.throws(() => compareScores([mk(BASE, { value: 1 })], [mk(HEAD, { value: 1, better: "higher" })]), /disagree/);
  // An unmeasured/skipped baseline placeholder does not conflict with a newly measured metric.
  const firstMeasured = compareScores(
    [mk(BASE, { value: null, unit: "ratio", better: "none", verdict: "skip" })],
    [mk(HEAD, { value: 0, unit: "count", better: "lower", verdict: "pass" })],
  );
  assert.equal(firstMeasured.rows[0].status, "new");
  assert.equal(firstMeasured.rows[0].reason, "first measured value");
});

test("budgets: first match wins, patterns, tolerance and validation", () => {
  assert.equal(budgetFor({ check: "bench.voice", metric: "wer", unit: "ratio" }).abs, 0.01);
  assert.equal(budgetFor({ check: "bench.ocr", metric: "cer", unit: "ratio" }).abs, 0.005);
  assert.equal(budgetFor({ check: "bench.transcribe", metric: "wer_0db", unit: "ratio" }).abs, 0.01);
  assert.deepEqual(budgetFor({ check: "bench.cutout", metric: "alpha_mae", unit: "ratio" }).limits, [{ op: "<=", value: 0.03 }]);
  // Costs between commits come from measured noise; the 10% swap rule only in the swap scorecard.
  assert.equal(budgetFor({ check: "bench.voice", metric: "first_ms", unit: "ms" }).gate, "noise");
  assert.equal(budgetFor({ check: "bench.voice", metric: "first_ms", unit: "ms" }, BUDGETS, "swap").rel, 0.1);
  assert.equal(budgetFor({ check: "anything", metric: "x", unit: "count" }).gate, "default");
  assert.equal(budgetFor({ check: "x", metric: "y", unit: "z" }, [{ check: "q" }]), null);
  assert.equal(budgetFor({ check: "bench.ocr", tool: "redact", metric: "cer" }, [{ tool: /^red/, abs: 2 }]).abs, 2);
  assert.equal(budgetFor({ check: "a.b", tool: null, metric: "m" }, [{ check: "a*b", tool: "-", abs: 3 }]).abs, 3);
  assert.equal(budgetTolerance({ abs: 0.01, rel: 0.1 }, 0.05), 0.01);
  assert.equal(budgetTolerance({ abs: 0.01, rel: 0.1 }, -5), 0.5);
  assert.equal(budgetTolerance(null, 5), 0);
  assert.equal(validateBudgets(BUDGETS), BUDGETS);
  assert.throws(() => validateBudgets([]));
  assert.throws(() => validateBudgets([{ abs: -1 }]));
  assert.throws(() => validateBudgets([{ limits: [{ op: "~", value: 1 }] }]));
  assert.throws(() => validateBudgets([{ metric: 3 }]));
  assert.throws(() => validateBudgets([{ note: "x" }]));
});

// CLI
const capture = async argv => {
  const out = [], err = [];
  const code = await main(argv, { log: s => out.push(s), error: s => err.push(s) });
  return { code, out: out.join("\n"), err: err.join("\n") };
};
const scoresDir = (base, head) => {
  const dir = mkdtempSync(join(tmpdir(), "score-cli-"));
  if (base.length) appendScores(base, { dir });
  if (head.length) appendScores(head, { dir });
  return dir;
};

test("cli compare: keep, revert, json fields and exit codes", async () => {
  const dir = scoresDir(many(BASE, [0.05, 0.05]), many(HEAD, [0.05, 0.051]));
  const keep = await capture(["compare", BASE, HEAD, "--dir", dir]);
  assert.equal(keep.code, 0, keep.err);
  assert.match(keep.out, /Verdict: KEEP/);
  assert.match(keep.out, /bench\.transcribe\|-\|wer_clean\|ci-mac/);
  // Short refs resolve by file prefix.
  const json = await capture(["compare", BASE.slice(0, 8), HEAD.slice(0, 8), "--dir", dir, "--json"]);
  assert.equal(json.code, 0, json.err);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.verdict, "keep");
  assert.equal(parsed.base.commit, BASE);
  for (const k of ["key", "base", "head", "delta", "tolerance", "status"]) assert.ok(k in parsed.rows[0], k);

  appendScores([mk(HEAD, { value: 0.2 }), mk(HEAD, { value: 0.2 }), mk(HEAD, { value: 0.2 })], { dir });
  appendScores([mk(BASE, { metric: "wer_0db", value: 0.1 })], { dir });
  const revert = await capture(["compare", BASE, HEAD, "--dir", dir, "--json"]);
  assert.equal(revert.code, 1);
  const r = JSON.parse(revert.out);
  assert.equal(r.verdict, "revert");
  assert.equal(r.counts.regressed, 1);
  assert.equal(r.counts.missing, 1);
});

test("cli compare: clean and dirty records at one commit", async () => {
  const dir = scoresDir([mk(BASE, { value: 0.05 })], [mk(BASE, { value: 0.09, dirty: true })]);
  assert.equal((await capture(["compare", BASE + ":clean", BASE + ":dirty", "--dir", dir])).code, 1);
  assert.equal((await capture(["compare", BASE + ":clean", BASE + ":clean", "--dir", dir])).code, 0);
  // A path to a scores file works as a ref.
  assert.equal((await capture(["compare", join(dir, BASE + ".jsonl") + ":clean", BASE + ":clean", "--dir", dir])).code, 0);
});

test("cli compare: bad input exits 2", async () => {
  const dir = scoresDir([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.05 })]);
  assert.equal((await capture(["compare", BASE, "--dir", dir])).code, 2);
  assert.equal((await capture(["compare", BASE, "c".repeat(40), "--dir", dir])).code, 2);
  assert.equal((await capture(["compare", BASE, HEAD + ":dirty", "--dir", dir])).code, 2, "no dirty records");
  assert.equal((await capture(["compare", BASE, HEAD, "--dir", dir, "--nope"])).code, 2);
  assert.equal((await capture(["frobnicate"])).code, 2);
  const budgets = join(dir, "bad-budgets.mjs");
  writeFileSync(budgets, "export const BUDGETS = [{ abs: -1 }];\n");
  assert.equal((await capture(["compare", BASE, HEAD, "--dir", dir, "--budgets", budgets])).code, 2);
  appendFileSync(join(dir, HEAD + ".jsonl"), JSON.stringify({ v: 1, metric: "free text here" }) + "\n");
  const bad = await capture(["compare", BASE, HEAD, "--dir", dir]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /Invalid/);
});

test("cli compare: a custom budgets file changes the verdict", async () => {
  const dir = scoresDir([mk(BASE, { value: 0.05 })], [mk(HEAD, { value: 0.07 })]);
  assert.equal((await capture(["compare", BASE, HEAD, "--dir", dir])).code, 1);
  const budgets = join(dir, "loose.mjs");
  writeFileSync(budgets, "export const BUDGETS = [{ abs: 0.05 }];\n");
  assert.equal((await capture(["compare", BASE, HEAD, "--dir", dir, "--budgets=" + budgets])).code, 0);
});

test("cli show lists one row per key", async () => {
  const dir = scoresDir(many(BASE, [0.05, 0.07, 0.06]), []);
  appendScores([mk(BASE, { metric: "wer_0db", value: 0.2, dirty: true })], { dir });
  const text = await capture(["show", BASE, "--dir", dir]);
  assert.equal(text.code, 0, text.err);
  assert.match(text.out, /wer_clean\|ci-mac\s+3\s+0\.06/);
  assert.match(text.out, /wer_0db\|ci-mac \*/);
  const json = JSON.parse((await capture(["show", BASE, "--dir", dir, "--json"])).out);
  assert.equal(json.rows.length, 2);
  assert.equal(json.rows.find(r => r.key.includes("wer_clean")).n, 3);
  assert.equal((await capture(["show", "c".repeat(40), "--dir", dir])).code, 2);
});

test("resolveRef reports ambiguous prefixes", () => {
  const dir = scoresDir([mk("abc1234" + "0".repeat(33), { value: 1 })], [mk("abc1234" + "1".repeat(33), { value: 1 })]);
  assert.throws(() => resolveRef("abc1234", { dir, cwd: dir }), /Ambiguous/);
});

test("Blur Faces budget: more faces at under 100 ms a photo keeps; a lost face or a slow photo reverts", async () => {
  const { budgetFor, BUDGETS } = await import("../scripts/loop/budgets.mjs");
  const r = (metric, unit) => ({ check: "bench.blur-faces", tool: "blur-faces", metric, unit });
  assert.equal(budgetFor(r("face_recall.group", "ratio"), BUDGETS).abs, 0);
  assert.equal(budgetFor(r("iou.small-tilted", "ratio"), BUDGETS).abs, 0.01);
  const ms = budgetFor(r("repeat_ms", "ms"), BUDGETS);
  assert.deepEqual(ms.limits, [{ op: "<=", value: 100 }]);
  // Other tools use the bench repeat-time budget measured from noise.
  assert.equal(budgetFor({ check: "bench.cutout", tool: "cutout", metric: "repeat_ms", unit: "ms" }, BUDGETS).why, "Bench repeat run");
});

test("Clean Contacts timing uses measured bench noise at submillisecond and longer durations", () => {
  const ms = (commit, metric, value, i) => score({ check: "bench.clean-contacts", tool: "clean-contacts", metric, unit: "ms", better: "lower",
    host: "ci-mac", value, git: { commit, dirty: false }, at: `2026-12-18T00:00:0${i}Z` });
  const pair = (metric, base, head) => compareScores([ms(BASE, metric, base, 0), ms(BASE, metric, base, 1)], [ms(HEAD, metric, head, 0), ms(HEAD, metric, head, 1)]).rows[0];
  // Seen in a real fixer run: 0.8 to 0.9 ms and 0.2 to 0.3 ms between two runs, both sides spread 0.
  assert.equal(pair("first_ms", 0.8, 0.9).status, "unchanged");
  assert.equal(pair("repeat_ms", 0.2, 0.3).status, "unchanged");
  assert.equal(pair("repeat_ms", 0.2, 0.5).status, "regressed");
  assert.equal(pair("repeat_ms", 20, 23).status, "unchanged");
  assert.equal(pair("repeat_ms", 20, 46).status, "regressed");
  assert.equal(budgetFor({ check: "guard.bench.clean-contacts", metric: "repeat_ms", unit: "ms" }).abs, undefined);
});
