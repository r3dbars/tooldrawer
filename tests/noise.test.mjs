import { DISCOVERY_SETS } from "./discovery-sets.mjs";
// Measured noise (docs/agent-loop.md, "Noise"): the stored table, how compare uses it, the repeat
// runner, and the check that keeps every gated metric and budget backed by at least five repeats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { appendScores, score } from "../scripts/loop/contracts.mjs";
import { BUDGETS, UNMEASURED } from "../scripts/loop/budgets.mjs";
import { compareScores, groupScores, main as scoreMain } from "../scripts/loop/score-cli.mjs";
import { buildEntries, formatTable, loadNoise, mergeTable, MIN_REPEATS, noiseSigma, robustSigma, sessionSpread, storedSigma, summarize } from "../scripts/loop/noise.mjs";
import { budgetProblems, missingNoise, releaseRequired, requirements } from "../scripts/loop/noise-required.mjs";
import { main as repeatMain, parseRepeat } from "../scripts/loop/repeat.mjs";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const rec = (commit, value, { metric = "repeat_ms", unit = "ms", better = "lower", check = "bench.transcribe", tool = "transcribe", host = "m5", dirty = false, i = 0 } = {}) =>
  score({ check, tool, metric, value, unit, better, host, git: { commit, dirty }, at: new Date(Date.UTC(2026, 11, 18, 10, 0, i)).toISOString() });
const reps = (commit, values, o) => values.map((v, i) => rec(commit, v, { ...o, i }));
const tableOf = entries => ({ v: 1, min_repeats: MIN_REPEATS, entries });
const ONLY_DEFAULT = [{ gate: "default", why: "none" }];

test("noise sigma: 0 only when every repeat agrees", () => {
  assert.equal(noiseSigma([0.2, 0.2, 0.2, 0.2, 0.2]), 0);
  // Four of five tie, so the MAD is 0, but one repeat moved: 1.2533 * mean |x - median| = 1.2533 * 0.004.
  assert.equal(robustSigma([0.1, 0.1, 0.1, 0.1, 0.12]), 0);
  assert.ok(Math.abs(noiseSigma([0.1, 0.1, 0.1, 0.1, 0.12]) - 0.0050132) < 1e-7);
  // Otherwise it is the robust sigma: 1.4826 * MAD. Median 100, deviations 0, 2, 4, 6, 10, MAD 4.
  assert.ok(Math.abs(noiseSigma([100, 102, 96, 106, 90]) - 5.9304) < 1e-9);
  const s = summarize([100, 102, 96, 106, 90]);
  assert.equal(s.n, 5);
  assert.equal(s.median, 100);
  assert.ok(Math.abs(s.rel_sigma - 0.059304) < 1e-9);
  assert.equal(summarize([3, 3, 3, 3, 3]).exact, true);
});

test("build: five clean non-null repeats at one commit, never pooled across commits", () => {
  const records = [
    ...reps(A, [100, 102, 96, 106, 90]),                       // 5 at A
    ...reps(B, [200, 200, 200, 200], { i: 10 }),               // only 4 at B
    ...reps(C, [50, 50, 50, 50, 50], { metric: "wer", unit: "ratio", i: 20 }),
    rec(C, null, { metric: "wer", unit: "ratio", i: 30 }),     // a skip does not count
    ...reps(C, [1, 2, 3, 4, 5], { metric: "first_ms", dirty: true }), // dirty never counts
  ];
  const e = buildEntries(records);
  assert.deepEqual(Object.keys(e).sort(), ["bench.transcribe|transcribe|repeat_ms|m5", "bench.transcribe|transcribe|wer|m5"]);
  const ms = e["bench.transcribe|transcribe|repeat_ms|m5"];
  assert.equal(ms.commit, A.slice(0, 10));
  assert.equal(ms.n, 5);
  assert.equal(ms.median, 100);
  assert.equal(ms.sigma, 5.9304);
  assert.equal(e["bench.transcribe|transcribe|wer|m5"].exact, true);
  assert.equal(e["bench.transcribe|transcribe|wer|m5"].sigma, 0);
  // The newest commit with five repeats wins.
  const newer = buildEntries([...records, ...reps(B, [300, 300, 300, 300, 310], { i: 40 })]);
  assert.equal(newer["bench.transcribe|transcribe|repeat_ms|m5"].commit, B.slice(0, 10));
});

test("sessions: timings that vary also record the spread of per-commit medians; exact metrics never do", () => {
  assert.equal(sessionSpread([100, 100]), null);
  // Medians 100, 100, 200: center 100, |log ratios| 0, 0, ln 2. 1.2533 * ln(2) / 3 = 0.289574.
  assert.ok(Math.abs(sessionSpread([100, 100, 200]) - 0.289574) < 1e-6);
  const records = [
    ...reps(A, [100, 102, 96, 106, 90]),
    rec(B, 200, { i: 10 }), rec(C, 100, { i: 11 }),
    ...reps(A, [0.5, 0.5, 0.5, 0.5, 0.5], { metric: "wer", unit: "ratio", i: 20 }), rec(B, 0.9, { metric: "wer", unit: "ratio", i: 30 }), rec(C, 0.1, { metric: "wer", unit: "ratio", i: 31 }),
  ];
  const e = buildEntries(records);
  const ms = e["bench.transcribe|transcribe|repeat_ms|m5"];
  assert.equal(ms.sessions, 3);
  assert.equal(ms.session_rel_sigma, 0.289574);
  assert.equal(e["bench.transcribe|transcribe|wer|m5"].session_rel_sigma, undefined);
  // A single record is judged by the larger of the two: 0.289574 * 400 = 115.83 > the repeats' 5.93.
  const t = tableOf(e);
  const s = storedSigma(t, { key: "bench.transcribe|transcribe|repeat_ms|m5", check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", median: 400 });
  assert.equal(s.from, "sessions");
  assert.ok(Math.abs(s.sigma - 115.8296) < 1e-3);
});

test("merge keeps keys with no new evidence and the file has one entry per line", () => {
  const old = tableOf({ "x|-|m|h": { check: "x", tool: null, metric: "m", n: 5, sigma: 1, commit: A, date: "2026-12-01" } });
  const fresh = { "y|-|m|h": { check: "y", tool: null, metric: "m", n: 6, sigma: 2, commit: B, date: "2026-12-18" } };
  const { table, added, kept } = mergeTable(old, fresh);
  assert.equal(added, 1);
  assert.equal(kept, 1);
  assert.deepEqual(Object.keys(table.entries), ["x|-|m|h", "y|-|m|h"]);
  assert.deepEqual(Object.keys(mergeTable(old, fresh, { fresh: true }).table.entries), ["y|-|m|h"]);
  const text = formatTable(table);
  assert.equal(text.split("\n").filter(l => l.includes('"commit"')).length, 2);
  // The file leaves out what the key says; loading puts it back.
  assert.ok(!text.includes('"check"'));
  const dir = mkdtempSync(join(tmpdir(), "noise-file-"));
  writeFileSync(join(dir, "n.json"), text);
  assert.deepEqual(loadNoise(join(dir, "n.json")).entries["y|-|m|h"], { check: "y", tool: null, metric: "m", host: "h", n: 6, sigma: 2, commit: B, date: "2026-12-18" });
});

test("stored sigma: the exact key, else the same measure on another host scaled by its relative sigma", () => {
  const t = tableOf({ "bench.transcribe|transcribe|repeat_ms|m5": { check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", n: 5, sigma: 10, rel_sigma: 0.1 } });
  assert.equal(storedSigma(t, { key: "bench.transcribe|transcribe|repeat_ms|m5", check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", median: 400 }).sigma, 10);
  const other = storedSigma(t, { key: "bench.transcribe|transcribe|repeat_ms|linux", check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", median: 400 });
  assert.equal(other.sigma, 40);
  assert.equal(other.scaled, true);
  assert.equal(storedSigma(t, { key: "z", check: "bench.transcribe", tool: "transcribe", metric: "first_ms", median: 1 }), null);
  // Fewer than five repeats is not evidence.
  assert.equal(storedSigma(tableOf({ k: { check: "c", tool: null, metric: "m", n: 4, sigma: 1 } }), { key: "k", check: "c", tool: null, metric: "m" }), null);
});

// Worked examples of the documented formula:
//   tolerance = max(budget, 3 * sqrt(sigma_base^2 + sigma_head^2))
// sigma of a side = its own robust sigma with 2+ records at the commit, else the stored sigma.
test("compare: one record a side uses the stored sigma (worked examples)", () => {
  const noise = tableOf({ "bench.transcribe|transcribe|repeat_ms|m5": { check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", n: 5, sigma: 10, rel_sigma: 0.025 } });
  const one = (b, h, n = noise, budgets = ONLY_DEFAULT) => compareScores([rec(A, b)], [rec(B, h)], { budgets, noise: n }).rows[0];
  // 3 * sqrt(10^2 + 10^2) = 42.43: +40 ms is noise, +45 ms is a regression.
  let r = one(400, 440);
  assert.equal(r.status, "unchanged");
  assert.ok(Math.abs(r.tolerance - 42.4264) < 1e-4);
  assert.equal(r.noise, "stored");
  assert.equal(r.reason, "within stored noise");
  assert.equal(one(400, 445).status, "regressed");
  assert.equal(one(400, 355).status, "improved");
  // Without the table one record a side has no spread at all: any worse move counts.
  assert.equal(one(400, 401, null).status, "regressed");
  // A budget wider than the noise still wins, and says so.
  r = one(400, 440, noise, [{ abs: 50, gate: "drift", why: "w" }]);
  assert.equal(r.tolerance, 50);
  assert.equal(r.reason, "within budget");
  // A family noise budget covers keys with no entry of their own, and is never narrowed by one.
  assert.equal(one(400, 445, null, [{ rel: 0.5, gate: "noise", why: "family" }]).status, "unchanged");
  assert.equal(one(400, 445, noise, [{ rel: 0.5, gate: "noise", why: "family" }]).status, "unchanged");
});

test("compare: repeats keep their own in-commit sigma; a single side borrows the stored one", () => {
  const noise = tableOf({ "bench.transcribe|transcribe|repeat_ms|m5": { check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", n: 5, sigma: 10, rel_sigma: 0.025 } });
  // Base 100, 110, 90: robust sigma 14.826. Head one record: stored 10. 3 * sqrt(14.826^2 + 10^2) = 53.6497.
  const r = compareScores(reps(A, [100, 110, 90]), [rec(B, 150)], { budgets: ONLY_DEFAULT, noise }).rows[0];
  assert.ok(Math.abs(r.tolerance - 53.6497) < 1e-3);
  assert.equal(r.noise, "mixed");
  assert.equal(r.status, "unchanged");
  // Both sides with repeats: the table is not used.
  const both = compareScores(reps(A, [100, 100, 100]), reps(B, [150, 150, 150]), { budgets: ONLY_DEFAULT, noise }).rows[0];
  assert.equal(both.noise, "repeats");
  assert.equal(both.tolerance, 0);
  assert.equal(both.status, "regressed");
});

test("compare: an exact metric with sigma 0 stored regresses on any worse move", () => {
  const noise = tableOf({ "bench.transcribe|transcribe|wer|m5": { check: "bench.transcribe", tool: "transcribe", metric: "wer", n: 5, sigma: 0, rel_sigma: 0, exact: true } });
  const o = { metric: "wer", unit: "ratio" };
  const r = compareScores([rec(A, 0.02, o)], [rec(B, 0.021, o)], { budgets: ONLY_DEFAULT, noise }).rows[0];
  assert.equal(r.status, "regressed");
  assert.equal(r.noise, "stored");
});

test("compare: a timing-family noise budget never widens a key stored as exact", () => {
  // How far a caption's edges sit from the speech is a quality metric in ms; it never varied in 5 repeats.
  const noise = tableOf({ "bench.add-captions|add-captions|phrase_edge_ms.clean|m5": { check: "bench.add-captions", tool: "add-captions", metric: "phrase_edge_ms.clean", unit: "ms", n: 5, sigma: 0, rel_sigma: 0, exact: true } });
  const o = { check: "bench.add-captions", tool: "add-captions", metric: "phrase_edge_ms.clean" };
  const family = [{ unit: "ms", rel: 2, gate: "noise", why: "family" }];
  assert.equal(compareScores([rec(A, 171, o)], [rec(B, 200, o)], { budgets: family, noise }).rows[0].status, "regressed");
  // Without the table, the family budget is all there is.
  assert.equal(compareScores([rec(A, 171, o)], [rec(B, 200, o)], { budgets: family, noise: null }).rows[0].status, "unchanged");
  // An approved allowance (not a noise budget) still applies to an exact key.
  assert.equal(compareScores([rec(A, 171, o)], [rec(B, 200, o)], { budgets: [{ abs: 50, gate: "drift", why: "w" }], noise }).rows[0].status, "unchanged");
});

const capture = async argv => { const out = [], err = []; const code = await scoreMain(argv, { log: s => out.push(s), error: s => err.push(s) }); return { code, out: out.join("\n"), err: err.join("\n") }; };

test("cli: noise build, show, compare --noise and --no-noise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noise-"));
  const dist = join(dir, "dist"), store = join(dir, "store"), file = join(dir, "noise.json");
  appendScores(reps(A, [400, 410, 390, 405, 395]), { dir: store });
  appendScores([rec(B, 400)], { dir: dist });
  appendScores([rec(C, 430)], { dir: dist });
  const built = await capture(["noise", "build", "--dir", dist, "--store", store, "--out", file]);
  assert.equal(built.code, 0, built.err);
  assert.match(built.out, /1 keys have 5\+ repeats/);
  const t = loadNoise(file);
  assert.equal(t.entries["bench.transcribe|transcribe|repeat_ms|m5"].sigma, 7.413);
  const shown = await capture(["noise", "show", "bench.transcribe*", "--file", file]);
  assert.match(shown.out, /bench\.transcribe\|transcribe\|repeat_ms\|m5\s+5\s+400\s+7\.41/);
  // With a budgets file that allows nothing, only the stored noise can keep +30 ms.
  const budgets = join(dir, "b.mjs");
  writeFileSync(budgets, 'export const BUDGETS = [{ gate: "default", why: "none" }];\n');
  const withNoise = await capture(["compare", B, C, "--dir", dist, "--noise", file, "--budgets", budgets, "--json"]);
  assert.equal(withNoise.code, 0, withNoise.out + withNoise.err);
  const row = JSON.parse(withNoise.out).rows[0];
  assert.equal(row.noise, "stored");
  assert.equal(row.reason, "within stored noise");
  assert.equal((await capture(["compare", B, C, "--dir", dist, "--no-noise", "--budgets", budgets])).code, 1);
  const text = await capture(["compare", B, C, "--dir", dist, "--noise", file, "--budgets", budgets]);
  // Three commits hold this key (400, 400, 430), so the session spread applies: 1.2533 * ln(430/400) / 3 * 430 = 12.99.
  assert.match(text.out, /12\.99 stored\s+within stored noise/);
});

test("repeat runner: refuses a dirty tree, records each repeat and saves them", () => {
  assert.throws(() => parseRepeat(["1", "discovery"]), /2 to 20/);
  assert.throws(() => parseRepeat(["5", "nope"]), /Unknown gate/);
  assert.deepEqual(parseRepeat(["5", "qa", "--", "tests/qa/x.spec.mjs"]).runs, [["node", "scripts/qa/run.mjs", "tests/qa/x.spec.mjs"]]);
  assert.deepEqual(parseRepeat(["3", "--", "node", "x.mjs"]).runs, [["node", "x.mjs"]]);
  const dir = mkdtempSync(join(tmpdir(), "repeat-"));
  const dist = join(dir, "dist"), store = join(dir, "store");
  const quiet = { log: () => {}, error: () => {} };
  assert.equal(repeatMain(["5", "discovery"], { git: a => a === "status" ? " M x" : A, run: () => 0, dist, store, ...quiet }), 2);
  let i = 0;
  const run = () => { appendScores([rec(A, 0.9 + (i++ % 2) * 0.01, { check: "discovery", tool: null, metric: "top1_rate", unit: "ratio", better: "higher", i })], { dir: dist }); return 0; };
  // Discovery repeats every registered set, including new rounds.
  assert.deepEqual(parseRepeat(["5", "discovery"]).runs.map(args => args.at(-1)), Object.keys(DISCOVERY_SETS));
  assert.equal(repeatMain(["5", "discovery"], { git: a => a === "status" ? "" : A, run, dist, store, ...quiet }), 0);
  assert.equal(readFileSync(join(store, A + ".jsonl"), "utf8").trim().split("\n").length, 5 * Object.keys(DISCOVERY_SETS).length);
  // A run that records nothing stops the repeat.
  assert.equal(repeatMain(["5", "discovery"], { git: a => a === "status" ? "" : A, run: () => 0, dist, store, ...quiet }), 1);
});

test("bench --repeat rejects a bad count before starting a browser", () => {
  const r = spawnSync(process.execPath, ["scripts/bench/run.mjs", "--run", "ocr", "--repeat", "0"], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /--repeat N/);
  assert.ok(!existsSync("dist/bench-0"));
});

// Keeps it honest: runs against whatever TOOL_METRICS and the release gate require right now.
test("every gated metric and required check has at least five measured repeats", async () => {
  const table = loadNoise();
  const miss = missingNoise(table, requirements({ release: await releaseRequired() }));
  const fills = [...new Set(miss.map(m => m.fill))];
  assert.deepEqual(miss.map(m => m.id), [],
    `${miss.length} keys lack ${MIN_REPEATS} measured repeats in scripts/loop/noise.json. Fill them in a heavy-job slot:\n` + fills.join("\n"));
});

test("every budget with a tolerance cites the noise it was set from", () => {
  const table = loadNoise();
  const problems = BUDGETS.flatMap(b => budgetProblems(b, table, UNMEASURED));
  assert.deepEqual(problems, [], "Run npm run score -- noise budgets and cite the measurement in scripts/loop/budgets.mjs.");
  // UNMEASURED names only budgets that exist and still lack a measurement.
  for (const u of UNMEASURED) {
    const b = BUDGETS.find(x => x.why === u.why);
    assert.ok(b, `UNMEASURED names a budget that no longer exists: ${u.why}`);
    assert.ok(!b.measured, `${u.why} is measured now; take it off UNMEASURED`);
    assert.ok(u.reason && u.measure, `${u.why}: give a reason and the command that measures it`);
  }
});

test("budget checks catch a missing or too-tight measurement", () => {
  const t = tableOf({ "c|-|m_ms|h": { check: "c", tool: null, metric: "m_ms", unit: "ms", n: 5, sigma: 10, rel_sigma: 0.1 } });
  const list = b => [b, { gate: "default", why: "d" }];
  const noMeasure = { check: "c", abs: 5, gate: "drift", why: "guess" };
  assert.match(budgetProblems(noMeasure, t, [], list(noMeasure))[0], /no measured source/);
  const tight = { check: "c", abs: 5, gate: "drift", why: "tight", measured: { sigma: 10, n: 5, keys: 1 } };
  assert.match(budgetProblems(tight, t, [], list(tight))[0], /below 3\*sqrt\(2\)\*sigma = 42\.4/);
  const ok = { check: "c", abs: 43, gate: "drift", why: "ok", measured: { sigma: 10, n: 5, keys: 1 } };
  assert.deepEqual(budgetProblems(ok, t, [], list(ok)), []);
  // A noise budget that covers what it cites but not what the committed table holds now fails too.
  const stale = { check: "c", rel: 0.3, gate: "noise", why: "stale", measured: { rel_sigma: 0.05, n: 5, keys: 1 } };
  assert.match(budgetProblems(stale, t, [], list(stale))[0], /below the table's noise now, 0\.424/);
  const swap = { check: "c", rel: 0.1, gate: "swap", why: "policy" };
  assert.deepEqual(budgetProblems(swap, t, [], list(swap)), []);
  // requirements: a gated threshold metric and the quality of each shipped task.
  const reqs = requirements({ metrics: { x: { tasks: ["x"], thresholds: { x: { "f1.easy": { op: ">=", value: 0.9 } } } } }, shipped: { x: "a" } });
  assert.deepEqual(reqs.map(r => r.id), ["bench.x|f1.easy", "bench.x|completed", "bench.x|first_ms", "bench.x|repeat_ms", "bench.x|cold_bytes", "bench.x|quality"]);
  assert.match(reqs[0].fill, /--run x --repeat 5/);
  const have = tableOf({ k: { check: "bench.x", tool: "x", metric: "f1.easy", n: 5, sigma: 0 } });
  assert.deepEqual(missingNoise(have, reqs).map(r => r.id), ["bench.x|completed", "bench.x|first_ms", "bench.x|repeat_ms", "bench.x|cold_bytes"]);
});

test("groupScores still reports n and spread for show", () => {
  const g = groupScores(reps(A, [1, 2, 3])).values().next().value;
  assert.equal(g.n, 3);
  assert.equal(g.sigma, 1.4826);
});

test("directory timing keys survive a noise table round trip", async () => {
  const { ENDPOINTS } = await import("../scripts/bench/mcp-perf-server.mjs");
  const metric = "server." + ENDPOINTS[1].slice(1).replaceAll("/", "-") + ".initialize.cold_ms";
  const key = "mcp-perf|-|" + metric + "|darwin";
  const file = join(mkdtempSync(join(tmpdir(), "edition-noise-")), "noise.json");
  const text = formatTable({ v: 1, min_repeats: 5, entries: { [key]: { n: 5, sigma: 2 } } });
  assert.match(text, /server\.directory\.initialize/);
  writeFileSync(file, text);
  assert.equal(loadNoise(file).entries[key].metric, metric);
});

test("parity noise requires every total even without per-run metadata", async () => {
  const release = (await releaseRequired()).filter(c => c.check === "parity");
  const reqs = requirements({ metrics: {}, release });
  const entries = { matched: { check: "parity", tool: null, metric: "pairs_matched", n: 5 } };
  assert.deepEqual(missingNoise({ entries }, reqs).map(r => r.metric), ["pairs_mismatched", "pairs_failed"]);
});

test("a fully skipped QA run contributes neither duration nor skip count to measured repeats", () => {
  const records = [];
  for (let i = 0; i < 5; i++) {
    const group = { check: "qa.e2e-data", tool: null, i };
    records.push(rec(A, i ? 1 : null, { ...group, metric: "passed", unit: "count", better: "higher" }),
      rec(A, i ? 0 : 1, { ...group, metric: "skipped", unit: "count", better: "none" }),
      rec(A, 100, { ...group, metric: "duration_ms" }));
    records.push(rec(A, 1, { ...group, tool: "spreadsheet", metric: "passed", unit: "count", better: "higher" }));
  }
  const entries = Object.values(buildEntries(records));
  assert.deepEqual(entries.map(e => [e.tool, e.n]), [["spreadsheet", 5]]);
});
