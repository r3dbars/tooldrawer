// The release score gate, baseline seeding and score history on merges into dev, with injected
// git and score runners: no repository, network or browser.
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { score, appendScores } from "../scripts/loop/contracts.mjs";
import { scoreGate, gateRecords, requiredChecks, parseReason } from "../scripts/loop/release-scores.mjs";
import { parseReleaseArgs, requireScores } from "../scripts/release.mjs";
import { benchTasks } from "../scripts/loop/seed-scores.mjs";
import { saveMerged, installHook, HOOK, loadScores, main as historyMain } from "../scripts/loop/history.mjs";
import { devMerge } from "../scripts/loop/dev-merge.mjs";

const BASE = "b".repeat(40), HEAD = "c".repeat(40), OTHER = "d".repeat(40);
const tmp = () => mkdtempSync(join(tmpdir(), "release-scores-"));
const METRICS = { voice: { tasks: ["voice"] }, transcribe: { tasks: ["transcribe"] } };

const rec = (commit, check, metric, value, extra = {}) => score({ check, metric, value, unit: extra.unit ?? "ratio", better: extra.better ?? "higher",
  tool: extra.tool ?? null, threshold: extra.threshold, git: { commit, dirty: !!extra.dirty }, at: `2026-12-18T10:0${extra.at ?? 0}:00.000Z` });
// The run totals and one per-tool record of `npm run parity` (scripts/parity/compare.mjs).
const parityRecs = (commit, mismatched = 0) => [
  rec(commit, "parity", "pairs_matched", 120 - mismatched, { unit: "count", threshold: { op: ">=", value: 120 } }),
  rec(commit, "parity", "pairs_mismatched", mismatched, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 } }),
  rec(commit, "parity", "pairs_failed", 0, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 } }),
  rec(commit, "parity.cutout", "web:directory.match", 1, { unit: "bool", tool: "cutout", threshold: { op: "==", value: 1 } }),
];
// A full set of required records at one commit, with some values overridden.
const full = (commit, v = {}) => [
  rec(commit, "check", "passed", v.passed ?? 15, { unit: "count", threshold: { op: ">=", value: 15 } }),
  rec(commit, "discovery", "top1_rate", v.top1 ?? 0.98, { threshold: { op: ">=", value: 0.9 } }),
  rec(commit, "discovery", "holdout_top1_rate", 0.95),
  rec(commit, "local-package", "checks_passed", 40, { unit: "count" }),
  rec(commit, "qa-required", "passed", v.browser ?? 10, { unit: "count", threshold: { op: ">=", value: 10 } }),
  ...(v.parity === false ? [] : parityRecs(commit, v.mismatched)),
  rec(commit, "bench.voice", "roundtrip_wer", v.wer ?? 0.02, { better: "lower", tool: "voice" }),
  rec(commit, "bench.transcribe", "wer.clean", 0.01, { better: "lower", tool: "transcribe" }),
  rec(commit, "bench.transcribe", "completed", 1, { unit: "bool", tool: "transcribe" }),
];
const fakeGit = (tags = { "live-20261218-bbbbbbb": BASE }) => (...args) => {
  if (args[0] === "rev-parse" && args[1] === "HEAD") return HEAD;
  if (args[0] === "tag") return Object.keys(tags).join("\n");
  if (args[0] === "rev-list" && args[1] === "-n") return tags[args[3]];
  if (args[0] === "merge-base") return BASE;
  throw Error("unexpected git " + args.join(" "));
};
const gate = (byCommit, opts = {}) => scoreGate({ head: HEAD, git: fakeGit(), load: c => byCommit[c] ?? [], metrics: METRICS, ...opts });

test("required checks: check, discovery, local-package and bench quality for each tool", () => {
  assert.deepEqual(requiredChecks(METRICS).map(c => c.id), ["check", "discovery", "discovery-holdout", "local-package", "qa-required", "parity", "bench.voice", "bench.transcribe"]);
  assert.ok(requiredChecks().length > 4, "built from TOOL_METRICS");
  assert.deepEqual(benchTasks(requiredChecks(METRICS)), ["voice", "transcribe"]);
});

test("a candidate cannot supply its own release baseline even with an override", () => {
  const git = (...args) => args[0] === "merge-base" ? HEAD : fakeGit({})(...args);
  const result = gate({ [HEAD]: full(HEAD) }, { git, allow: "accept regressions" });
  assert.equal(result.ok, false);
  assert.equal(result.allowed, false);
  assert.equal(result.refused, "same-baseline");
});

test("release refuses when the last release has no stored scores: a missing baseline is never a pass", () => {
  const r = gate({ [HEAD]: full(HEAD) });
  console.log(r.lines.join("\n"));
  assert.equal(r.ok, false);
  assert.equal(r.refused, "no-baseline");
  assert.match(r.lines.join("\n"), /live-20261218-bbbbbbb has no stored scores.*never a pass/s);
  assert.equal(gate({ [HEAD]: full(HEAD) }, { allow: "owner accepts" }).ok, false, "the override does not cover a missing baseline");
  // Dirty records do not count as a baseline.
  assert.equal(gate({ [BASE]: full(BASE).map(r => ({ ...r, dirty: true })), [HEAD]: full(HEAD) }).refused, "no-baseline");
});

test("release refuses when the candidate lacks a required check entirely", () => {
  const head = full(HEAD).filter(r => r.check !== "bench.transcribe" && r.check !== "local-package");
  // completed alone is not a quality score.
  head.push(rec(HEAD, "bench.transcribe", "completed", 1, { unit: "bool", tool: "transcribe" }));
  const r = gate({ [BASE]: full(BASE), [HEAD]: head });
  console.log(r.lines.join("\n"));
  assert.equal(r.refused, "missing-required");
  assert.deepEqual(r.missingRequired.map(c => c.id), ["local-package", "bench.transcribe"]);
  assert.match(r.lines.join("\n"), /local-package, bench\.transcribe\.\n.*\n  npm run score:candidate$/m, "names the one command that fills them in");
});

test("release refuses a regression or a missing key and names them; --allow-regression lets it through and is recorded", () => {
  const head = full(HEAD, { wer: 0.08, top1: 0.97 }).concat(rec(HEAD, "bench.voice.candidate", "roundtrip_wer", 0.5, { better: "lower" }));
  const base = full(BASE).concat(rec(BASE, "bench.voice", "wer.clean", 0.01, { better: "lower", tool: "voice" }));
  const r = gate({ [BASE]: base, [HEAD]: head });
  console.log(r.lines.join("\n"));
  assert.equal(r.ok, false);
  assert.equal(r.refused, "regressed");
  assert.deepEqual(r.failing.map(x => x.status + " " + x.key).sort(),
    ["missing bench.voice|voice|wer.clean|darwin", "regressed bench.voice|voice|roundtrip_wer|darwin", "regressed discovery|-|top1_rate|darwin"]
      .map(s => s.replace("darwin", process.platform)).sort());
  assert.ok(!r.rows.some(x => x.check === "bench.voice.candidate"), "candidate adapters do not gate a release");
  const recs = gateRecords(r, { git: { commit: HEAD, dirty: false } });
  assert.equal(recs.find(x => x.metric === "score_gate").verdict, "fail");
  assert.equal(recs.find(x => x.metric === "regressed").value, 2);

  const allowed = gate({ [BASE]: base, [HEAD]: head }, { allow: "voice model swap approved" });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.failing.length, 3, "the override still prints the keys");
  const a = gateRecords(allowed, { git: { commit: HEAD, dirty: false } });
  assert.equal(a.find(x => x.metric === "allow_regression").value, 1);
  assert.ok(!JSON.stringify(a).includes("voice model swap"), "the reason stays out of score records");
});

test("a rerun of a pass/fail check replaces the run before it at the same commit", () => {
  const check = (passed, minute) => rec(HEAD, "check", "passed", passed, { unit: "count", threshold: { op: ">=", value: 15 }, at: minute });
  const browser = (passed, minute) => rec(HEAD, "qa-required", "passed", passed, { unit: "count", threshold: { op: ">=", value: 10 }, at: minute });
  const others = full(HEAD).filter(r => !["check", "qa-required"].includes(r.check));
  const verdict = (...runs) => gate({ [BASE]: full(BASE), [HEAD]: [...others, ...runs] });
  assert.equal(verdict(check(2, 1), check(15, 2), browser(4, 1), browser(10, 2)).ok, true, "failed, then passed");
  assert.deepEqual(verdict(check(15, 1), check(2, 2), browser(10, 1)).failing.map(x => x.check), ["check"], "passed, then failed");
  assert.deepEqual(verdict(check(15, 1), browser(10, 1), browser(4, 2)).failing.map(x => x.check), ["qa-required"]);
});

// One `npm run verify:local-package`. A full run prepares the models, a release's quick one skips them.
const packageRun = (commit, minute, { passed = 33, failed = 0, skipped, full: prepared = false } = {}) => [
  rec(commit, "local-package", "checks_passed", passed + (prepared ? 8 : 0), { unit: "count", at: minute }),
  rec(commit, "local-package", "checks_failed", failed, { unit: "count", better: "lower", threshold: { op: "<=", value: 0 }, at: minute }),
  rec(commit, "local-package", "checks_skipped", skipped ?? (prepared ? 0 : 13), { unit: "count", better: "lower", at: minute }),
  rec(commit, "local-package", "cli.help", 90, { unit: "ms", better: "lower", at: minute }),
  ...(prepared ? [rec(commit, "local-package", "cache.prepare:cutout", 9000, { unit: "ms", better: "lower", at: minute })] : []),
];
const withoutPackage = commit => full(commit).filter(r => r.check !== "local-package");

test("a full package run is not compared with the quick one a release makes", () => {
  const run = packageRun, others = withoutPackage;
  const base = [...others(BASE), ...run(BASE, 1), ...run(BASE, 2, { full: true }), ...run(BASE, 3, { full: true })];
  assert.equal(gate({ [BASE]: base, [HEAD]: [...others(HEAD), ...run(HEAD, 1)] }).ok, true, "nothing changed");
  const worse = gate({ [BASE]: base, [HEAD]: [...others(HEAD), ...run(HEAD, 1, { passed: 32 })] });
  assert.deepEqual(worse.failing.map(x => x.metric), ["checks_passed"], "one check fewer passes");
  assert.deepEqual(gate({ [BASE]: base, [HEAD]: [...others(HEAD), ...run(HEAD, 1, { full: true })] }).missingRequired.map(c => c.id), ["local-package"],
    "a full run alone does not stand in for the quick one");
  const skips = gate({ [BASE]: base, [HEAD]: [...others(HEAD), ...run(HEAD, 1, { skipped: 14 })] });
  assert.equal(skips.ok, true, "a new tool adds steps the quick run skips");
  assert.match(skips.lines.join("\n"), /skips 14 steps, 13 at live-/, "but a step that stopped running looks the same, so it is said");
});

test("a full package run that failed holds the release until a newer one passes", () => {
  const base = [...withoutPackage(BASE), ...packageRun(BASE, 1)];
  const verdict = (...runs) => gate({ [BASE]: base, [HEAD]: [...withoutPackage(HEAD), ...packageRun(HEAD, 5), ...runs.flat()] });
  const bad = verdict(packageRun(HEAD, 1, { full: true }), packageRun(HEAD, 2, { full: true, failed: 2 }));
  assert.equal(bad.refused, "regressed");
  assert.match(bad.lines.join("\n"), /local-package.*checks_failed.* -> 2 .*full package run.*npm run verify:local-package/);
  assert.equal(verdict(packageRun(HEAD, 1, { full: true, failed: 2 }), packageRun(HEAD, 2, { full: true })).ok, true);
  // A run that failed while it downloaded a model has no cache.prepare key. Its run_id still says full.
  const early = [...packageRun(HEAD, 1, { failed: 1 })].map(r => ({ ...r, run_id: "full" }));
  assert.equal(verdict(early).refused, "regressed", "failed before the first model was ready");
});

test("a later failed run at the last release does not lower the bar", () => {
  const head = [...withoutPackage(HEAD), ...packageRun(HEAD, 1, { passed: 33 })];
  const base = (...runs) => gate({ [BASE]: [...withoutPackage(BASE), ...runs.flat()], [HEAD]: head });
  assert.deepEqual(base(packageRun(BASE, 1, { passed: 36 }), packageRun(BASE, 2, { passed: 33, failed: 3 })).failing.map(x => x.metric), ["checks_passed"]);
  assert.equal(base(packageRun(BASE, 1, { passed: 36 }), packageRun(BASE, 2, { passed: 33 })).ok, true, "the newest run that passed counts");
  assert.equal(base(packageRun(BASE, 2, { passed: 33, failed: 3 })).ok, true, "with no run that passed, the newest counts");
});

test("parity is required of the candidate; a last release from before parity shows it as new, not missing", () => {
  // The candidate has no parity run: refused, with the command that makes one.
  const none = gate({ [BASE]: full(BASE, { parity: false }), [HEAD]: full(HEAD, { parity: false }) });
  assert.equal(none.refused, "missing-required");
  assert.deepEqual(none.missingRequired.map(c => c.id), ["parity"]);
  assert.match(none.lines.join("\n"), /npm run score:candidate/);
  // The first gated release after parity: the baseline has none of its records. Not a refusal.
  const first = gate({ [BASE]: full(BASE, { parity: false }), [HEAD]: full(HEAD) });
  console.log(first.lines.join("\n"));
  assert.equal(first.ok, true, "a baseline without parity records does not hold the release");
  const rows = first.rows.filter(x => x.check === "parity");
  assert.deepEqual(rows.map(x => x.metric + " " + x.status).sort(), ["pairs_failed new", "pairs_matched new", "pairs_mismatched new"]);
  assert.ok(!first.rows.some(x => x.check === "parity.cutout"), "per-tool records stay in history, the totals gate");
  // A mismatch in the candidate's first parity run still fails, though the baseline has none.
  const bad = gate({ [BASE]: full(BASE, { parity: false }), [HEAD]: full(HEAD, { mismatched: 2 }) });
  assert.equal(bad.refused, "regressed");
  assert.deepEqual(bad.failing.map(x => x.metric).sort(), ["pairs_matched", "pairs_mismatched"]);
  // Once both have parity, a new mismatch regresses.
  const later = gate({ [BASE]: full(BASE), [HEAD]: full(HEAD, { mismatched: 1 }) });
  assert.equal(later.refused, "regressed");
  assert.ok(later.failing.some(x => x.metric === "pairs_mismatched" && x.status === "regressed"));
});

test("one tool that fails in the browser holds a release, even when the last release has no such record", () => {
  const before = full(BASE).filter(r => r.check !== "qa-required");
  const none = gate({ [BASE]: before, [HEAD]: full(HEAD).filter(r => r.check !== "qa-required") });
  assert.equal(none.refused, "missing-required");
  assert.deepEqual(none.missingRequired.map(c => c.id), ["qa-required"]);
  assert.equal(gate({ [BASE]: before, [HEAD]: full(HEAD) }).ok, true, "a first run that passes is new, not a refusal");
  const bad = gate({ [BASE]: before, [HEAD]: full(HEAD, { browser: 9 }) });
  assert.equal(bad.refused, "regressed");
  assert.deepEqual(bad.failing.map(x => x.check + " " + x.metric), ["qa-required passed"]);
});

test("release passes when nothing gated got worse", () => {
  const r = gate({ [BASE]: full(BASE), [HEAD]: full(HEAD, { wer: 0 }) });
  assert.equal(r.ok, true);
  assert.equal(r.failing.length, 0);
  assert.equal(r.rows.find(x => x.metric === "roundtrip_wer").status, "improved");
});

test("release arguments and requireScores", () => {
  assert.deepEqual(parseReleaseArgs([], HEAD), { publish: false, allow: null, allowDrift: null });
  assert.deepEqual(parseReleaseArgs(["--publish", HEAD, "--allow-regression", "known slower cold start"], HEAD), { publish: true, allow: "known slower cold start", allowDrift: null });
  assert.deepEqual(parseReleaseArgs(["--allow-package-drift", "readme only", "--publish", HEAD], HEAD), { publish: true, allow: null, allowDrift: "readme only" });
  assert.throws(() => parseReleaseArgs(["--allow-package-drift"], HEAD), /--allow-package-drift needs a reason/);
  assert.throws(() => parseReleaseArgs(["--publish", OTHER], HEAD), /check the current commit first/);
  assert.throws(() => parseReleaseArgs(["--allow-regression"], HEAD), /needs a reason/);
  assert.throws(() => parseReason("two\nlines"), /one line/);

  const writes = [], saved = [];
  const write = (id, records, opts) => writes.push({ id, records, save: opts.save });
  const ok = requireScores(HEAD, { gate: () => gate({ [BASE]: full(BASE), [HEAD]: full(HEAD) }), write, save: c => saved.push(c), log: () => {} });
  assert.equal(ok.ok, true);
  assert.deepEqual(saved, [HEAD], "the candidate's scores are saved before the comparison");
  assert.equal(writes[0].id, "release");
  assert.equal(writes[0].save, true);
  assert.throws(() => requireScores(HEAD, { gate: () => gate({ [HEAD]: full(HEAD) }), write, save: () => {}, log: () => {} }),
    /Release refused by the score gate \(no-baseline\)/);
});

test("merges into dev: measured scores are saved; else a stored commit with the same tree lends its clean records", () => {
  const root = tmp(), dist = join(root, "dist"), store = join(root, "store");
  const trees = commits => new Map(commits.map(c => [c, c === OTHER ? "tree-2" : "tree-1"]));
  appendScores([rec(BASE, "check", "passed", 15, { unit: "count" }), rec(BASE, "check", "failed", 1, { unit: "count", dirty: true })], { dir: dist });
  const merged = saveMerged(HEAD, { trees, dist, store });
  assert.equal(merged.ok, true);
  assert.equal(merged.source, "same-tree");
  assert.deepEqual(merged.from, [BASE]);
  const copied = loadScores(HEAD, { dist, store });
  assert.equal(copied.length, 1, "only clean records describe the tree");
  assert.equal(copied[0].commit, HEAD);
  assert.equal(saveMerged(HEAD, { trees, dist, store }).source, "measured", "the second time it has its own");
  assert.equal(saveMerged(OTHER, { trees, dist, store }).ok, false, "a different tree never borrows scores");

  const out = [];
  const code = historyMain(["save-merge", OTHER], { git: () => OTHER, env: { TOOLDRAWER_LOOP_HOME: root }, out: m => out.push(m), err: m => out.push(m), trees });
  assert.equal(code, 1);
  assert.match(out.join("\n"), /Run npm run check at it/);
});

test("dev:merge merges on dev only, then saves the merged commit's scores", () => {
  const log = [];
  const git = state => (...args) => {
    if (args[0] === "branch") return state.branch;
    if (args[0] === "status") return state.dirty ? " M x" : "";
    if (args[0] === "rev-parse") return HEAD;
    throw Error("unexpected");
  };
  const merges = [];
  const r = devMerge("goal6/example", { git: git({ branch: "dev" }), merge: b => merges.push(b), save: c => ({ ok: true, source: "same-tree", from: [BASE], added: 3, commit: c }), log: m => log.push(m) });
  assert.equal(r.ok, true);
  assert.deepEqual(merges, ["goal6/example"]);
  assert.match(log[0], /Saved its scores \(same tree as bbbbbbb\): 3 new/);
  assert.throws(() => devMerge("x", { git: git({ branch: "main" }), merge: () => {}, save: () => {} }), /from a checkout of dev/);
  assert.throws(() => devMerge("x", { git: git({ branch: "dev", dirty: true }), merge: () => {}, save: () => {} }), /Commit or set aside/);
  const none = devMerge("x", { git: git({ branch: "dev" }), merge: () => {}, save: () => ({ ok: false }), log: m => log.push(m) });
  assert.equal(none.ok, false);
  assert.match(log.at(-1), /Run npm run check/);
});

test("post-merge hook: installs once, never replaces another hook", () => {
  const root = tmp(), file = join(root, "hooks", "post-merge");
  const git = () => file;
  assert.equal(installHook({ git }), file);
  assert.equal(readFileSync(file, "utf8"), HOOK);
  assert.ok(statSync(file).mode & 0o100);
  assert.match(HOOK, /save-merge HEAD --quiet \|\| true/);
  assert.equal(installHook({ git }), file, "installing again is fine");
  writeFileSync(file, "#!/bin/sh\necho mine\n");
  assert.throws(() => installHook({ git }), /already holds another hook/);
  assert.ok(existsSync(file));
});

test("release judges one record a side against the stored noise, as score compare does", () => {
  // A timing on a required check: 1000 ms at the release, 1300 ms now, one record each.
  const t = (commit, v) => rec(commit, "bench.transcribe", "repeat_ms", v, { unit: "ms", better: "lower", tool: "transcribe" });
  const byCommit = { [BASE]: [...full(BASE), t(BASE, 1000)], [HEAD]: [...full(HEAD), t(HEAD, 1300)] };
  const zero = [{ gate: "default", why: "none" }];
  const key = "bench.transcribe|transcribe|repeat_ms|" + full(HEAD)[0].env.os;
  const noise = { v: 1, min_repeats: 5, entries: { [key]: { check: "bench.transcribe", tool: "transcribe", metric: "repeat_ms", unit: "ms", n: 5, sigma: 80, rel_sigma: 0.08 } } };
  // 3 * sqrt(2) * 80 = 339 ms of measured noise covers +300 ms; with no table it is a regression.
  assert.equal(gate(byCommit, { budgets: zero, noise }).ok, true);
  const without = gate(byCommit, { budgets: zero, noise: null });
  assert.equal(without.ok, false);
  assert.deepEqual(without.failing.map(r => r.metric), ["repeat_ms"]);
});
test("release gate subprocess refuses missing parity even with an override and allows an accepted regression", () => {
  // Invoke only the score decision. All git, score reads and writes stay in memory.
  const script = `
    import { readFileSync } from "node:fs";
    import { requireScores } from "./scripts/release.mjs";
    import { scoreGate } from "./scripts/loop/release-scores.mjs";
    const { BASE, HEAD, metrics, records, allow } = JSON.parse(readFileSync(0, "utf8"));
    const git = (${fakeGit.toString()})();
    try {
      requireScores(HEAD, { allow, save() {}, write() {},
        gate: opts => scoreGate({ ...opts, git, metrics, load: c => records[c] }) });
    } catch (e) { console.error(e.message); process.exitCode = 1; }
  `;
  function run(head, allow, status, pattern) {
    const input = JSON.stringify({ BASE, HEAD, metrics: METRICS, records: { [BASE]: full(BASE), [HEAD]: head }, allow });
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: new URL("../", import.meta.url), input, encoding: "utf8" });
    assert.equal(child.status, status, child.stderr);
    assert.match(child.stdout + child.stderr, pattern);
  }
  run(full(HEAD, { parity: false }), "synthetic exception", 1, /missing-required/);
  run(full(HEAD, { mismatched: 1 }), null, 1, /regressed +parity.*pairs_mismatched/);
  run(full(HEAD, { mismatched: 1 }), "synthetic exception", 0, /Allowed by --allow-regression/);
});
