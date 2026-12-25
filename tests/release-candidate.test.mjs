// The score-gated release path, with injected runners: `npm run score:candidate` fills in exactly
// the scores the gate lacks, `npm run score:seed` measures a release with that release's own
// scripts, and both stop in seconds when a checkout cannot run the checks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { score } from "../scripts/loop/contracts.mjs";
import { candidate, candidatePlan, main as candidateMain } from "../scripts/loop/candidate-scores.mjs";
import { missingRequired } from "../scripts/loop/release-scores.mjs";
import { requireCandidateScores } from "../scripts/release.mjs";
import { preflight } from "../scripts/loop/preflight.mjs";
import { seed, seedPlan, scriptsAt, wholeRunRecords } from "../scripts/loop/seed-scores.mjs";
import { loadScores } from "../scripts/loop/history.mjs";
import { testTempDir } from "./fixture-dir.mjs";

const BASE = "b".repeat(40), HEAD = "c".repeat(40), OTHER = "d".repeat(40);
const tmp = t => testTempDir(t, "release-candidate-");
const METRICS = { voice: { tasks: ["voice"] }, transcribe: { tasks: ["transcribe"] }, cutout: { tasks: ["cutout", "cutout-hard"] } };
const AT = "2026-12-18T10:00:00.000Z";
const rec = (commit, check, metric, value, extra = {}) => score({ check, metric, value, unit: extra.unit ?? "ratio", better: extra.better ?? "higher",
  tool: extra.tool ?? null, git: { commit, dirty: !!extra.dirty }, at: AT });
const have = {
  check: c => [rec(c, "check", "passed", 16, { unit: "count" })],
  discovery: c => [rec(c, "discovery", "top1_rate", 0.98), rec(c, "discovery", "holdout_top1_rate", 0.97)],
  "local-package": c => [rec(c, "local-package", "checks_passed", 40, { unit: "count" })],
  parity: c => ["pairs_matched", "pairs_mismatched", "pairs_failed"].map((m, i) => rec(c, "parity", m, i ? 0 : 120, { unit: "count" })),
  "qa-required": c => [rec(c, "qa-required", "passed", 10, { unit: "count" })],
  bench: (c, task, tool) => [rec(c, "bench." + task, "iou", 0.9, { tool })],
};

// A fake checkout: a git runner whose HEAD and status the test controls, and a score store in memory.
function checkout({ records = [], status = "", heads = [HEAD] } = {}) {
  const state = { records: [...records], status, heads: [...heads], runs: [], saved: [], slots: [], released: 0, logs: [] };
  state.git = (...args) => {
    if (args.join(" ") === "rev-parse HEAD") return state.heads.length > 1 ? state.heads.shift() : state.heads[0];
    if (args[0] === "status") return state.status;
    throw Error("unexpected git " + args.join(" "));
  };
  state.load = commit => state.records.filter(r => r.commit === commit);
  state.opts = (more = {}) => ({ git: state.git, load: state.load, metrics: METRICS, log: m => state.logs.push(m), deps: () => [],
    save: c => { state.saved.push(c); return { added: 3, kept: 0 }; },
    slot: async ({ owner, pollMs }) => { state.slots.push({ owner, pollMs }); return { release() { state.released++; } }; },
    run: (cmd, args, o) => { state.runs.push({ cmd, args, env: o.env }); return 0; }, ...more });
  return state;
}

test("candidate: a candidate missing bench tasks gets exactly those run, in one slot, then saved", async () => {
  const c = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.bench(HEAD, "voice", "voice")] });
  const r = await candidate(c.opts({ port: 9401, run: (cmd, args, o) => {
    c.runs.push({ cmd, args, env: o.env });
    c.records.push(...have.bench(HEAD, "transcribe", "transcribe"), ...have.bench(HEAD, "cutout", "cutout"), ...have.bench(HEAD, "cutout-hard", "cutout"));
    return 0;
  } }));
  console.log(c.logs.join("\n"));
  assert.deepEqual(r.missingBefore.map(x => x.id), ["bench.transcribe", "bench.cutout", "bench.cutout-hard"]);
  assert.deepEqual(c.runs, [{ cmd: "node", args: ["scripts/bench/run.mjs", "--run", "transcribe", "cutout", "cutout-hard"], env: { QA_PORT: "9401" } }],
    "only the missing tasks, in one bench run, on the given QA_PORT");
  assert.deepEqual(c.saved, [HEAD]);
  assert.deepEqual(c.slots, [{ owner: "score:candidate " + HEAD.slice(0, 7), pollMs: 25000 }]);
  assert.equal(c.released, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(r.missingAfter, []);
  assert.match(c.logs.join("\n"), /Every required check has a stored score/);
});

test("candidate: check first; a step whose checks an earlier step already wrote is skipped", async () => {
  const c = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.bench(HEAD, "voice", "voice"), ...have.bench(HEAD, "transcribe", "transcribe"),
    ...have.bench(HEAD, "cutout", "cutout"), ...have.bench(HEAD, "cutout-hard", "cutout")] });
  const plan = candidatePlan(missingRequired(HEAD, { load: c.load, metrics: METRICS }), { port: 9401 });
  assert.deepEqual(plan.map(s => s.id), ["check", "discovery", "discovery-holdout", "local-package"]);
  const r = await candidate(c.opts({ run: (cmd, args) => {
    c.runs.push(args[0]);
    if (args[0] === "scripts/check.mjs") c.records.push(...have.check(HEAD), ...have.discovery(HEAD));
    if (args[0] === "scripts/verify-local-package.mjs") c.records.push(...have["local-package"](HEAD));
    return 0;
  } }));
  assert.deepEqual(c.runs, ["scripts/check.mjs", "scripts/verify-local-package.mjs"], "check wrote discovery, so discovery did not run again");
  assert.deepEqual(r.steps.map(s => s.id + (s.skipped ? ":skip" : "")), ["check", "discovery:skip", "discovery-holdout:skip", "local-package"]);
  assert.equal(r.port, null, "no bench, no port");
  assert.equal(r.ok, true);
});

test("candidate: a failed step leaves the result not ok and names what is still missing", async () => {
  const c = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.bench(HEAD, "voice", "voice")] });
  const r = await candidate(c.opts({ port: 9401, run: () => 1 }));
  assert.equal(r.ok, false);
  assert.equal(r.refused, null);
  assert.match(c.logs.join("\n"), /Still missing: bench\.transcribe, bench\.cutout, bench\.cutout-hard/);
  assert.equal(c.released, 1);
});

test("candidate: a dirty tree is refused before anything runs", async () => {
  const c = checkout({ status: " M src/app.js" });
  const r = await candidate(c.opts({ port: 9401 }));
  assert.equal(r.refused, "dirty");
  assert.equal(r.ok, false);
  assert.deepEqual(c.runs, []);
  assert.deepEqual(c.slots, [], "no slot taken");
  assert.match(c.logs.join("\n"), /uncommitted changes/);
});

test("candidate: a HEAD that moves stops the run and saves nothing; records from the move do not count", async () => {
  // HEAD at start, still HEAD before check, then another commit.
  const c = checkout({ heads: [HEAD, HEAD, OTHER] });
  const r = await candidate(c.opts({ port: 9401 }));
  assert.equal(r.refused, "head-moved");
  assert.deepEqual(c.runs.map(x => x.args[0]), ["scripts/check.mjs"], "nothing runs after the move");
  assert.deepEqual(c.saved, []);
  assert.equal(c.released, 1, "the slot is released");
  assert.match(c.logs.join("\n"), /HEAD moved from ccccccc to ddddddd/);

  // A move during the last step is caught after it.
  const last = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.bench(HEAD, "voice", "voice")],
    heads: [HEAD, HEAD, OTHER] });
  const r2 = await candidate(last.opts({ port: 9401 }));
  assert.equal(r2.refused, "head-moved");
  assert.equal(last.runs.length, 1);
  assert.deepEqual(last.saved, []);

  // The head guard marks such records dirty; dirty records never satisfy the gate.
  assert.deepEqual(missingRequired(HEAD, { load: () => have.check(HEAD).map(x => ({ ...x, dirty: true })), metrics: {} }).map(x => x.id),
    ["check", "discovery", "discovery-holdout", "local-package", "qa-required", "parity"]);
});

test("candidate: three slots left by a crashed job do not hold it up", async t => {
  const home = tmp(t), before = process.env.TOOLDRAWER_LOOP_HOME;
  process.env.TOOLDRAWER_LOOP_HOME = home;
  t.after(() => { if (before == null) delete process.env.TOOLDRAWER_LOOP_HOME; else process.env.TOOLDRAWER_LOOP_HOME = before; });
  const pid = Number(spawnSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }).stdout);
  mkdirSync(join(home, "locks/.gone"), { recursive: true });
  for (const n of [1, 2, 3]) {
    const dir = join(home, "locks/slot-" + n);
    mkdirSync(dir);
    writeFileSync(join(dir, "owner"), JSON.stringify({ owner: "crashed", pid, host: hostname() }));
    // First seen gone 31 minutes ago.
    writeFileSync(join(home, "locks/.gone/slot-" + n), `${pid} ${statSync(dir).mtimeMs}\n${Date.now() - 31 * 60000}\n`);
  }
  const c = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.bench(HEAD, "voice", "voice")] });
  await candidate(c.opts({ port: 9401, waitMs: 300, slot: undefined }));
  assert.equal(c.runs.length, 1);
  assert.match(c.logs.join("\n"), /slots are taken; waiting\.\nslot-1: crashed pid \d+ \(gone\), held/);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) test(`candidate: ${signal} stops the running step and its server, starts no other, and frees the slot`, async t => {
  const cwd = tmp(t), home = tmp(t), put = (f, body) => { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), body); };
  // Like a browser step: blocked on a runner that starts its server in a process group of its own and closes it on SIGINT only.
  put("scripts/check.mjs", 'import { spawnSync } from "node:child_process"; spawnSync(process.execPath, ["runner.mjs"], { stdio: "inherit" });');
  put("runner.mjs", `import { spawn } from "node:child_process";
    const server = spawn(process.execPath, ["-e", "console.log('check runs'); setTimeout(() => {}, 30000)"], { stdio: "inherit", detached: true });
    process.on("SIGINT", () => { server.kill(); process.exit(); });`);
  put("tests/discovery-bench.mjs", 'console.log("discovery runs");');
  const run = spawn(process.execPath, ["--input-type=module", "-e", `import { main } from ${JSON.stringify(new URL("../scripts/loop/candidate-scores.mjs", import.meta.url).href)};
    process.exitCode = await main({}, { cwd: ${JSON.stringify(cwd)}, git: (...a) => a[0] === "status" ? "" : "${HEAD}", load: () => ${JSON.stringify([...have.parity(HEAD), ...have["qa-required"](HEAD), ...have["local-package"](HEAD)])},
      metrics: {}, deps: () => [], save() { console.log("saved"); } });`], { env: { ...process.env, TOOLDRAWER_LOOP_HOME: home } });
  let out = "", sent = 0;
  run.stdout.on("data", d => { out += d; if (!sent && /check runs/.test(out)) { sent = Date.now(); run.kill(signal); } });
  // The output closes when the last process that can write to it is gone, the server included.
  const [code] = await once(run, "close");
  assert.equal(code, 130, out);
  assert.ok(Date.now() - sent < 15000, "the step or its server went on");
  assert.doesNotMatch(out, /discovery runs|saved/);
  assert.match(out, new RegExp(`Stopped by ${signal} during check\\.`));
  assert.deepEqual(readdirSync(join(home, "locks")), []);
});

test("candidate: a checkout that cannot run the checks fails in seconds with the fix, before taking a slot", async () => {
  const c = checkout();
  const deps = () => [{ need: "wrangler", problem: "the pinned wrangler 4.175.0 is not installed", fix: "npm ci   (in /repo)" }];
  await assert.rejects(candidate(c.opts({ port: 9401, deps })), /cannot start:\n  the pinned wrangler 4\.175\.0 is not installed\. Fix: npm ci/);
  assert.deepEqual(c.runs, []);
  assert.deepEqual(c.slots, []);
  // A bench-only candidate needs none of them.
  const b = checkout({ records: [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.bench(HEAD, "voice", "voice")] });
  assert.equal((await candidate(b.opts({ port: 9401, deps }))).refused, null);
});

test("candidate: nothing missing runs nothing; --dry-run prints the plan; a bad port is refused", async () => {
  const all = [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...["voice", "transcribe", "cutout", "cutout-hard"].flatMap(t => have.bench(HEAD, t, null))];
  const c = checkout({ records: all });
  assert.equal((await candidate(c.opts())).ok, true);
  assert.deepEqual(c.slots, []);
  const d = checkout();
  const logs = [];
  assert.equal(await candidateMain({ "dry-run": true, port: "9401" }, { ...d.opts(), log: m => logs.push(m) }), 0);
  assert.deepEqual(d.runs, []);
  assert.match(logs.join("\n"), /QA_PORT=9401 node scripts\/bench\/run\.mjs --run voice transcribe cutout cutout-hard/);
  const errs = [];
  assert.equal(await candidateMain({ port: "80" }, { ...checkout().opts(), error: m => errs.push(m) }), 2);
  assert.match(errs.join(""), /--port/);
});

test("release: refuses in seconds when bench scores are missing and prints the one command; check and local-package it runs itself", () => {
  const logs = [];
  const load = () => [...have.parity(HEAD), ...have["qa-required"](HEAD), ...have.bench(HEAD, "voice", "voice")];
  assert.throws(() => requireCandidateScores(HEAD, { load, metrics: METRICS, log: (...m) => logs.push(m.join("")) }), /missing candidate scores \(3\)\. Nothing was run/);
  assert.match(logs.join("\n"), /bench\.transcribe, bench\.cutout, bench\.cutout-hard\.\n.*\n  npm run score:candidate/);
  const benchDone = () => ["voice", "transcribe", "cutout", "cutout-hard"].flatMap(t => have.bench(HEAD, t, null));
  assert.deepEqual(requireCandidateScores(HEAD, { load: () => [...benchDone(), ...have.parity(HEAD), ...have["qa-required"](HEAD)], metrics: METRICS, log: () => {} }), [], "the release runs check, discovery and local-package itself");
});

test("preflight: names the missing wrangler pin, the package's modules and the model cache, each with its fix", t => {
  const root = tmp(t);
  const put = (f, body) => { mkdirSync(dirname(join(root, f)), { recursive: true }); writeFileSync(join(root, f), body); };
  put("package.json", JSON.stringify({ devDependencies: { wrangler: "4.175.0" } }));
  put("packages/tooldrawer/package.json", JSON.stringify({ dependencies: { "@modelcontextprotocol/sdk": "1.0.0" } }));
  let p = preflight(root);
  assert.deepEqual(p.map(x => x.need), ["wrangler", "package", "models"]);
  assert.match(p[0].fix, /npm ci/);
  assert.match(p[1].fix, /npm ci --prefix packages\/tooldrawer/);
  assert.match(p[2].fix, /npm run models -- --cache/);
  put("node_modules/.bin/wrangler", "");
  put("node_modules/wrangler/package.json", JSON.stringify({ version: "4.170.0" }));
  p = preflight(root, { source: "/elsewhere" });
  assert.match(p[0].problem, /node_modules has wrangler 4\.170\.0, package\.json pins 4\.175\.0/);
  assert.match(p[0].fix, /--install/, "a seed worktree can install the commit's own pin");
  put("node_modules/wrangler/package.json", JSON.stringify({ version: "4.175.0" }));
  put("packages/tooldrawer/node_modules/.keep", "");
  put("dist/qa-models/" + "a".repeat(64) + ".bin", "x");
  assert.deepEqual(preflight(root), []);
  assert.deepEqual(preflight(root, { needs: [] }), []);
});

// A fake repository for seeding: `worktree add` writes the commit's own scripts into the worktree.
function seedRepo(t, { parity = false, benchGroups = 'const groups = {\n  voice: ["kokoro"],\n};', localReport = true, status = "" } = {}) {
  const root = tmp(t), calls = [];
  const git = (...args) => {
    calls.push(args.join(" "));
    if (args[0] === "rev-parse" && args[1] === "HEAD") return HEAD;
    if (args[0] === "rev-parse" && args[3] === "live-20261218-bbbbbbb^{commit}") return BASE;
    if (args[0] === "tag") return "live-20261218-bbbbbbb";
    if (args[0] === "rev-list") return BASE;
    if (args[0] === "worktree" && args[1] === "add") {
      const w = args[3];
      if (parity) {
        mkdirSync(join(w, "scripts/parity"), { recursive: true });
        writeFileSync(join(w, "scripts/parity/run.mjs"), "// synthetic runner");
      }
      mkdirSync(join(w, "scripts/bench"), { recursive: true });
      writeFileSync(join(w, "scripts/bench/run.mjs"), benchGroups + "\nconst [flag] = [];\n");
      writeFileSync(join(w, "scripts/verify-local-package.mjs"), localReport ? "options: { report: { type: \"string\" } }" : "options: {}");
      return "";
    }
    if (args[0] === "worktree" && args[1] === "remove") return "";
    if (args[0] === "-C" && args[2] === "status") return status;
    throw Error("unexpected git " + args.join(" "));
  };
  mkdirSync(join(root, "work"));
  return { root, calls, git, store: join(root, "store"), tmp: join(root, "work"), source: join(root, "src") };
}
const benchReport = (cwd, port, task, dirty) => {
  mkdirSync(join(cwd, `dist/bench-${port}`), { recursive: true });
  // Older bench scripts call the tree dirty for any untracked file, such as the seed's links.
  writeFileSync(join(cwd, `dist/bench-${port}/results.json`), JSON.stringify({ utc: AT, head: BASE, dirty,
    results: [{ task, id: "kokoro", coldBytes: 1, firstMs: 1, medianMs: 1, scores: [{ name: "s0", wer: { edits: 0, count: 8, rate: 0 } }] }] }));
};
const localReport = file => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ startedAt: "2026-12-18T09:00:00Z", finishedAt: "2026-12-18T09:10:00Z", result: "pass",
    environment: { platform: "darwin", arch: "arm64", node: "v24.1.0" }, perf: [], checks: [{ status: "pass" }] }));
};

test("seed: runs the release's own npm run check in the worktree; a check that writes no scores is recorded as one whole run", async t => {
  const repo = seedRepo(t);
  const runs = [];
  let elapsed = 0;
  const run = (cmd, args, { cwd, env }) => {
    runs.push({ cmd, args: args.join(" "), cwd, scores: env.TOOLDRAWER_SCORES_DIR, home: env.TOOLDRAWER_LOOP_HOME });
    if (args[0] === "scripts/verify-local-package.mjs") localReport(args.at(-1));
    if (args[1] === "bench:models") benchReport(cwd, env.QA_PORT, args.at(-1), true);
    elapsed += 60000;
    return 0;
  };
  const r = await seed({ baseline: true, port: 9401, tasks: ["voice", "transcribe"], git: repo.git, run, store: repo.store, tmp: repo.tmp,
    source: repo.source, deps: () => [], clock: () => elapsed, log: () => {} });
  const worktree = runs[0].cwd;
  assert.deepEqual(runs.map(x => x.cmd + " " + x.args), ["npm run check",
    `node scripts/verify-local-package.mjs --release --skip-models --perf warn --report ${join(worktree, "dist/local-package/seed-report.json")}`,
    "npm run bench:models -- --run voice"], "the commit's own scripts; transcribe is not in its bench, so it never runs");
  assert.ok(runs.every(x => x.cwd === worktree && x.scores === join(worktree, "dist/scores")), "every run inside the worktree, writing to its dist/scores");
  assert.ok(runs.every(x => x.home.startsWith(worktree)), "the commit's own writers never touch the real store");
  const stored = loadScores(BASE, { dist: join(repo.root, "none"), store: repo.store });
  const check = stored.filter(x => x.check === "check");
  assert.deepEqual(check.map(x => x.metric + "=" + x.value).sort(), ["duration_ms=60000", "failed=0", "passed=1"]);
  assert.ok(!check.some(x => x.metric.startsWith("step.")), "never this checkout's step list");
  assert.deepEqual([...new Set(stored.map(x => x.check))].sort(), ["bench.voice", "check", "local-package"]);
  assert.ok(stored.every(x => x.commit === BASE && !x.dirty), "untracked links alone do not make the release's tree dirty");
  assert.deepEqual(r.parts.map(p => (p.task ?? p.part) + ":" + p.ok + (p.absent ? ":absent" : "")), ["check:true", "local-package:true", "voice:true", "transcribe:false:absent", "parity:true:absent"]);
  assert.ok(repo.calls.some(c => c.startsWith("worktree remove --force")));
});

test("seed: a release whose check writes step scores is stored as it recorded them, with its discovery records", async t => {
  const repo = seedRepo(t, { localReport: false });
  const run = (cmd, args, { cwd, env }) => {
    if (args[1] === "check") {
      // The release's own writer: its own step names, its discovery sets.
      mkdirSync(env.TOOLDRAWER_SCORES_DIR, { recursive: true });
      const own = [rec(BASE, "check", "step.old-step.passed", 1, { unit: "bool" }), rec(BASE, "check", "passed", 9, { unit: "count" }),
        rec(BASE, "discovery", "top1_rate", 0.97, { dirty: true })];
      appendFileSync(join(env.TOOLDRAWER_SCORES_DIR, BASE + ".jsonl"), own.map(x => JSON.stringify(x)).join("\n") + "\n{\"not\":\"a score\"}\n");
      return 1; // and it failed
    }
    if (args[0] === "scripts/verify-local-package.mjs") {
      assert.ok(!args.includes("--report"), "an older script without --report runs with its own flags");
      localReport(join(cwd, `dist/local-package/report-${process.platform}-${process.arch}.json`));
    }
    return 0;
  };
  const logs = [];
  const r = await seed({ ref: "live-20261218-bbbbbbb", port: 9401, only: ["check", "local-package"], git: repo.git, run, store: repo.store,
    tmp: repo.tmp, source: repo.source, deps: () => [], log: m => logs.push(m) });
  const stored = loadScores(BASE, { dist: join(repo.root, "none"), store: repo.store });
  assert.deepEqual(stored.filter(x => x.check === "check").map(x => x.metric).sort(), ["passed", "step.old-step.passed"], "no whole-run records added");
  assert.equal(stored.find(x => x.check === "discovery").value, 0.97);
  assert.ok(stored.some(x => x.check === "local-package"));
  assert.deepEqual(r.parts.map(p => p.part + ":" + p.ok), ["check:false", "local-package:true"]);
  assert.match(logs.join("\n"), /1 record the commit wrote do not match the current contract/);
});

test("seed: tracked changes in the worktree keep records dirty; the whole-run records say so too", () => {
  const recs = wholeRunRecords({ ok: false, ms: 5, git: { commit: BASE, dirty: true } });
  assert.deepEqual(recs.map(x => x.metric + "=" + x.value + ":" + x.verdict), ["passed=0:fail", "failed=1:fail", "duration_ms=5:info"]);
  assert.ok(recs.every(x => x.dirty));
});

test("seed: a worktree that cannot run the checks fails in seconds, before running anything, and is removed", async t => {
  const repo = seedRepo(t);
  const runs = [];
  const started = Date.now();
  const deps = (root, { needs, source }) => {
    assert.deepEqual(needs, ["wrangler", "package", "models"]);
    assert.equal(source, repo.source);
    return [{ need: "package", problem: `${root}/packages/tooldrawer/node_modules is missing`, fix: `npm ci --prefix packages/tooldrawer   (in ${source})` }];
  };
  await assert.rejects(seed({ baseline: true, port: 9401, git: repo.git, run: (...a) => { runs.push(a); return 0; }, store: repo.store, tmp: repo.tmp,
    source: repo.source, deps, log: () => {} }), /score:seed bbbbbbb cannot start:\n.*packages\/tooldrawer\/node_modules is missing\. Fix: npm ci --prefix packages\/tooldrawer/);
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(runs, []);
  assert.ok(repo.calls.some(c => c.startsWith("worktree remove --force")));
  assert.ok(!existsSync(join(repo.store)), "nothing saved");
});

test("seed: the plan and what the commit's own scripts support", t => {
  const w = tmp(t);
  mkdirSync(join(w, "scripts/bench"), { recursive: true });
  writeFileSync(join(w, "scripts/bench/run.mjs"), 'const groups = {\n  voice: ["kokoro"],\n  "cutout-hard": ["ormbg"],\n};\n');
  const has = scriptsAt(w);
  assert.deepEqual([...has.tasks], ["voice", "cutout-hard"]);
  assert.equal(has.report, false);
  const plan = seedPlan({ commit: BASE, port: 9401, tasks: ["voice", "transcribe"], worktree: "/w", has });
  assert.deepEqual(plan.steps.map(s => s.part + (s.task ? ":" + s.task : "") + (s.absent ? ":absent" : "")), ["check", "local-package", "bench:voice", "bench:transcribe:absent", "parity:absent"]);
  assert.deepEqual(plan.steps[0].args, ["run", "check"]);
});

test("candidate runs the required browser set by itself when only that is missing", async () => {
  const c = checkout({ records: [...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have.parity(HEAD)] });
  const result = await candidate(c.opts({ metrics: {}, port: 9401, run(cmd, args, { env }) {
    // Saved models would hide a download that no longer works.
    assert.deepEqual([cmd, args, env], ["node", ["scripts/qa/required.mjs"], { QA_PORT: "9401", QA_MODEL_CACHE: "0" }]);
    c.records.push(...have["qa-required"](HEAD));
    return 0;
  } }));
  assert.deepEqual(result.steps.map(s => s.id), ["qa-required"]);
  assert.equal(result.ok, true);
});

test("candidate collects a full parity run alone when totals are partial or from different runs", async () => {
  const c = checkout({ records: [...have.check(HEAD), ...have.discovery(HEAD), ...have["local-package"](HEAD), ...have["qa-required"](HEAD),
    ...have.parity(HEAD).map(r => ({ ...r, check: "parity.partial" })),
    ...have.parity(HEAD).map(r => ({ ...r, run_id: r.metric }))] });
  await assert.rejects(candidate(c.opts({ metrics: {}, port: 80 })), /--port/);
  const result = await candidate(c.opts({ metrics: {}, port: 9401, run(cmd, args, { env }) {
    assert.equal(cmd, "node");
    assert.deepEqual(args, ["scripts/parity/run.mjs", "--port", "9401"]);
    assert.deepEqual(env, { QA_PORT: "9401" });
    c.records.push(...have.parity(HEAD));
    return 0;
  } }));
  assert.deepEqual(result.steps.map(s => s.id), ["parity"]);
  assert.equal(result.ok, true);
  assert.deepEqual(c.saved, [HEAD]);
});

test("seed saves the commit's own parity totals when the runner exists", async t => {
  const repo = seedRepo(t, { parity: true });
  const r = await seed({ ...repo, baseline: true, only: ["parity"], port: 9401, deps: () => [], log() {},
    run(cmd, args, { env }) {
      assert.equal(cmd, "npm");
      assert.deepEqual(args, ["run", "parity", "--", "--port", "9401"]);
      assert.equal(env.QA_PORT, "9401");
      mkdirSync(env.TOOLDRAWER_SCORES_DIR, { recursive: true });
      writeFileSync(join(env.TOOLDRAWER_SCORES_DIR, BASE + ".jsonl"), have.parity(BASE).map(r => JSON.stringify(r)).join("\n") + "\n");
      return 0;
    } });
  assert.equal(r.saved.added, 3);
  assert.equal(r.parts[0].ok, true);
});
