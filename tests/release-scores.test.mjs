// The release score gate, baseline seeding and score history on merges into dev, with injected
// git and score runners: no repository, network or browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { score, appendScores } from "../scripts/loop/contracts.mjs";
import { scoreGate, gateRecords, requiredChecks, parseReason } from "../scripts/loop/release-scores.mjs";
import { parseReleaseArgs, requireScores } from "../scripts/release.mjs";
import { seed, seedPlan, benchTasks } from "../scripts/loop/seed-scores.mjs";
import { saveMerged, installHook, HOOK, loadScores, main as historyMain } from "../scripts/loop/history.mjs";
import { devMerge } from "../scripts/loop/dev-merge.mjs";
import { stepRunner, writeGateScores } from "../scripts/loop/gate-scores.mjs";

const BASE = "b".repeat(40), HEAD = "c".repeat(40), OTHER = "d".repeat(40);
const tmp = () => mkdtempSync(join(tmpdir(), "release-scores-"));
const METRICS = { voice: { tasks: ["voice"] }, clip: { same: "voice" }, extract: { tasks: ["ocr"] } };

const rec = (commit, check, metric, value, extra = {}) => score({ check, metric, value, unit: extra.unit ?? "ratio", better: extra.better ?? "higher",
  tool: extra.tool ?? null, threshold: extra.threshold, git: { commit, dirty: !!extra.dirty }, at: "2026-12-18T10:00:00.000Z" });
// A full set of required records at one commit, with some values overridden.
const full = (commit, v = {}) => [
  rec(commit, "check", "passed", v.passed ?? 15, { unit: "count", threshold: { op: ">=", value: 15 } }),
  rec(commit, "discovery", "top1_rate", v.top1 ?? 0.98, { threshold: { op: ">=", value: 0.9 } }),
  rec(commit, "discovery", "holdout_top1_rate", 0.95),
  rec(commit, "local-package", "checks_passed", 40, { unit: "count" }),
  rec(commit, "bench.voice", "roundtrip_wer", v.wer ?? 0.02, { better: "lower", tool: "voice" }),
  rec(commit, "bench.ocr", "cer", 0.01, { better: "lower", tool: "extract" }),
  rec(commit, "bench.ocr", "completed", 1, { unit: "bool", tool: "extract" }),
];
const fakeGit = (tags = { "live-20261218-bbbbbbb": BASE }) => (...args) => {
  if (args[0] === "rev-parse" && args[1] === "HEAD") return HEAD;
  if (args[0] === "tag") return Object.keys(tags).join("\n");
  if (args[0] === "rev-list" && args[1] === "-n") return tags[args[3]];
  if (args[0] === "merge-base") return BASE;
  throw Error("unexpected git " + args.join(" "));
};
const gate = (byCommit, opts = {}) => scoreGate({ head: HEAD, git: fakeGit(), load: c => byCommit[c] ?? [], metrics: METRICS, ...opts });

test("required checks: check, discovery, local-package and bench quality for each tool with its own metric", () => {
  assert.deepEqual(requiredChecks(METRICS).map(c => c.id), ["check", "discovery", "discovery-holdout", "local-package", "bench.voice", "bench.ocr"]);
  assert.ok(requiredChecks().length > 4, "built from TOOL_METRICS");
  assert.deepEqual(benchTasks(requiredChecks(METRICS)), ["voice", "ocr"]);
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
  const head = full(HEAD).filter(r => r.check !== "bench.ocr" && r.check !== "local-package");
  // completed alone is not a quality score.
  head.push(rec(HEAD, "bench.ocr", "completed", 1, { unit: "bool", tool: "extract" }));
  const r = gate({ [BASE]: full(BASE), [HEAD]: head });
  console.log(r.lines.join("\n"));
  assert.equal(r.refused, "missing-required");
  assert.deepEqual(r.missingRequired.map(c => c.id), ["local-package", "bench.ocr"]);
  assert.match(r.lines.join("\n"), /npm run bench:models -- --run ocr/);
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

test("release passes when nothing gated got worse", () => {
  const r = gate({ [BASE]: full(BASE), [HEAD]: full(HEAD, { wer: 0 }) });
  assert.equal(r.ok, true);
  assert.equal(r.failing.length, 0);
  assert.equal(r.rows.find(x => x.metric === "roundtrip_wer").status, "improved");
});

test("release arguments and requireScores", () => {
  assert.deepEqual(parseReleaseArgs([], HEAD), { publish: false, allow: null });
  assert.deepEqual(parseReleaseArgs(["--publish", HEAD, "--allow-regression", "known slower cold start"], HEAD), { publish: true, allow: "known slower cold start" });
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

test("seed: checks out the commit in a temporary worktree, runs the required checks, saves to the store", async () => {
  const root = tmp(), store = join(root, "store"), calls = [];
  const git = (...args) => {
    calls.push(args.join(" "));
    if (args[0] === "rev-parse" && args[1] === "HEAD") return HEAD;
    if (args[0] === "tag") return "live-20261218-bbbbbbb";
    if (args[0] === "rev-list") return BASE;
    if (args[0] === "worktree" && args[1] === "add") { mkdirSync(args[3], { recursive: true }); return ""; }
    if (args[0] === "worktree" && args[1] === "remove") return "";
    throw Error("unexpected git " + args.join(" "));
  };
  const run = (cmd, args, { cwd, env }) => {
    if (args[0] === "scripts/verify-local-package.mjs") {
      mkdirSync(dirname(args.at(-1)), { recursive: true });
      writeFileSync(args.at(-1), JSON.stringify({ startedAt: "2026-12-18T09:00:00Z", finishedAt: "2026-12-18T09:10:00Z", result: "pass",
        environment: { platform: "darwin", arch: "arm64", node: "v24.1.0" }, perf: [], checks: [{ status: "pass" }] }));
      return 0;
    }
    const task = args.at(-1);
    if (task === "ocr") return 1; // a task this old commit does not have
    mkdirSync(join(cwd, `dist/bench-${env.QA_PORT}`), { recursive: true });
    writeFileSync(join(cwd, `dist/bench-${env.QA_PORT}/results.json`), JSON.stringify({ utc: "2026-12-18T10:00:00.000Z", head: BASE, dirty: false,
      results: [{ task, id: "kokoro", coldBytes: 1, firstMs: 1, medianMs: 1, scores: [{ name: "s0", wer: { edits: 0, count: 8, rate: 0 } }] }] }));
    return 0;
  };
  const check = async ({ dir, git: g }) => {
    const steps = stepRunner("check", ["build-ui"], { git: g });
    await steps.step("build-ui", () => {});
    writeGateScores("check", steps.records(), { dir });
  };
  mkdirSync(join(root, "work"));
  const plan = seedPlan({ commit: BASE, port: 9341, tasks: ["voice", "ocr"], worktree: "/w" });
  assert.deepEqual(plan.steps.map(s => s.part + (s.task ? ":" + s.task : "")), ["check", "local-package", "bench:voice", "bench:ocr"]);
  const r = await seed({ baseline: true, port: 9341, tasks: ["voice", "ocr"], git, run, check, store, log: () => {}, tmp: join(root, "work") });
  assert.equal(r.commit, BASE);
  const stored = loadScores(BASE, { dist: join(root, "none"), store });
  assert.deepEqual([...new Set(stored.map(x => x.check))].sort(), ["bench.voice", "check", "local-package"]);
  assert.ok(stored.every(x => x.commit === BASE && !x.dirty));
  assert.deepEqual(r.parts.map(p => p.ok), [true, true, true, false], "the missing task is reported, not hidden");
  assert.ok(calls.some(c => c.startsWith("worktree add --detach")) && calls.some(c => c.startsWith("worktree remove --force")));
  await assert.rejects(seed({ baseline: true, git, store, tmp: join(root, "work") }), /--port/);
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
  const t = (commit, v) => rec(commit, "bench.ocr", "repeat_ms", v, { unit: "ms", better: "lower", tool: "extract" });
  const byCommit = { [BASE]: [...full(BASE), t(BASE, 1000)], [HEAD]: [...full(HEAD), t(HEAD, 1300)] };
  const zero = [{ gate: "default", why: "none" }];
  const key = "bench.ocr|extract|repeat_ms|" + full(HEAD)[0].env.os;
  const noise = { v: 1, min_repeats: 5, entries: { [key]: { check: "bench.ocr", tool: "extract", metric: "repeat_ms", unit: "ms", n: 5, sigma: 80, rel_sigma: 0.08 } } };
  // 3 * sqrt(2) * 80 = 339 ms of measured noise covers +300 ms; with no table it is a regression.
  assert.equal(gate(byCommit, { budgets: zero, noise }).ok, true);
  const without = gate(byCommit, { budgets: zero, noise: null });
  assert.equal(without.ok, false);
  assert.deepEqual(without.failing.map(r => r.metric), ["repeat_ms"]);
});
