// Every gate in GATES (scripts/loop/gate-scores.mjs) writes score records. Two proofs per gate:
// statically, its entry point imports the shared writer and calls it with its id; and a run, real
// for the cheap gates (check:fast, discovery, a tiny Playwright run with the QA reporter) and with
// injected runners or the gate's own adapter on a fixture report for the heavy ones.
// Adding a gate to GATES fails this file until it has a proof in PROOFS below.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main as requiredMain } from "../scripts/qa/required.mjs";
import { GATES, gateFor, stepRunner, writeGateScores, failedScore } from "../scripts/loop/gate-scores.mjs";
import { fromBench, fromFleetSummary, fromLocalPackage, fromMcpPerf, fromVoiceReceipt, fromQaTests, qaTestsFromReport } from "../scripts/loop/collect.mjs";
import { validateScore } from "../scripts/loop/contracts.mjs";
import { STEPS, runCheck } from "../scripts/check.mjs";
import { main as voiceGateMain } from "../scripts/voice/gate.mjs";
import { requireScores } from "../scripts/release.mjs";
import { compareCase, parityScores } from "../scripts/parity/compare.mjs";
import { main as parityMain } from "../scripts/parity/run.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const WRITER = join(ROOT, "scripts/loop/gate-scores.mjs");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const git = { commit: SHA, dirty: false };
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), "gate-scores-")); after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const readDir = dir => existsSync(dir) ? readdirSync(dir).flatMap(f => readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map(l => validateScore(JSON.parse(l)))) : [];
const has = (rs, check, metric, tool = null) => rs.find(r => r.check === check && r.metric === metric && r.tool === tool);
const node = (args, env) => spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8", env: { ...process.env, ...env } });

test("GATES is one consistent list", () => {
  assert.equal(new Set(GATES.map(g => g.id)).size, GATES.length);
  for (const g of GATES) {
    assert.ok(existsSync(join(ROOT, g.entry)), `${g.id}: ${g.entry} exists`);
    assert.ok(g.checks.length && g.command, g.id);
  }
  assert.throws(() => writeGateScores("no-such-gate", []), /Unknown gate/);
  const r = failedScore({ check: "discovery", metric: "top1_rate", unit: "ratio", git });
  assert.equal(r.verdict, "fail");
  assert.throws(() => writeGateScores("discovery", [r].map(x => ({ ...x, check: "bench.voice" })), { dir: tmp() }), /cannot write check bench\.voice/);
});

// Each gate's entry point imports the shared writer and calls it (or the writer passed in as its
// default) with its own id. Removing the call fails here even where a run is too heavy for a test.
test("every gate's entry point calls the shared writer with its id", () => {
  for (const g of GATES) {
    const src = readFileSync(join(ROOT, g.entry), "utf8");
    const specifiers = [...src.matchAll(/(?:from\s+|import\()\s*["']([^"']+gate-scores\.mjs)["']/g)].map(m => resolve(dirname(join(ROOT, g.entry)), m[1]));
    assert.ok(specifiers.includes(WRITER), `${g.entry} imports scripts/loop/gate-scores.mjs`);
    assert.match(src, new RegExp(`\\b(writeGateScores|write)\\(\\s*"${g.id.replace(/[.*]/g, "\\$&")}"`), `${g.entry} writes ${g.id} records`);
  }
  // Every Playwright run with the QA config goes through the reporter.
  const config = readFileSync(join(ROOT, "tests/qa/playwright.config.mjs"), "utf8");
  assert.match(config, /new URL\("\.\/score-reporter\.mjs", import\.meta\.url\)/);
  assert.match(config, /\[REPORTER\]\]/);
  // The check gate also saves to the durable store when it finishes.
  assert.match(readFileSync(join(ROOT, "scripts/check.mjs"), "utf8"), /save\(git\.commit/);
});

test("a check whose scores cannot be saved still reports its own result", async () => {
  const lines = [], opts = { git, dir: tmp(), log: line => lines.push(line), save: () => { throw Error("disk full"); } };
  await assert.rejects(runCheck({ ...opts, body: steps => steps.step("build-ui", () => { throw Error("the build broke"); }) }), /the build broke/);
  assert.match(lines.join("\n"), /Scores were not saved.*disk full[^]*check FAILED at build-ui: 0 of 16 steps passed/);
  lines.length = 0;
  await runCheck({ ...opts, body: async steps => { for (const name of STEPS) await steps.step(name, () => {}); } });
  assert.equal(lines.at(-1), "check passed: 16 of 16 steps.");
  await assert.rejects(runCheck({ ...opts, body: async steps => { await steps.step("build-ui", () => {}); throw Error("no free port"); } }), /no free port/);
  assert.match(lines.at(-1), /^check FAILED: 1 of 16 steps passed/, "an error between two steps is not a pass");
});

test("a check that is stopped saves no score and ends the step it was running", async () => {
  // A checkout whose first step does not end by itself. The check judges the checkout it sits in.
  const cwd = tmp(), sh = (...args) => assert.equal(spawnSync("git", args, { cwd }).status, 0);
  for (const file of ["scripts/check.mjs", "scripts/args.mjs", "scripts/local-worker.mjs", "scripts/loop/contracts.mjs", "scripts/loop/gate-scores.mjs", "scripts/loop/history.mjs",
    "tests/discovery-sets.mjs", ".bun-version", "node_modules/.bin/wrangler"]) cpSync(join(ROOT, file), join(cwd, file));
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { "build:ui": "node step.mjs" } }));
  // A plain Node parent does not forward signals. Its child keeps the output open if orphaned.
  writeFileSync(join(cwd, "step.mjs"), `
    import { spawn } from "node:child_process";
    spawn(process.execPath, ["-e", 'console.log("step runs"); setTimeout(() => {}, 30000);'], { stdio: "inherit" });
  `);
  // For a direct signal, keep another process in check's group. It must survive to report the exit.
  writeFileSync(join(cwd, "observer.mjs"), `
    import { spawn } from "node:child_process";
    const check = spawn(process.execPath, [process.argv[2]], { stdio: "inherit" });
    console.log("check pid", check.pid);
    check.on("exit", code => { console.log("observer survived"); process.exitCode = code ?? 2; });
  `);
  sh("init", "-q");
  sh("add", ".");
  sh("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
  // Ctrl-C reaches every process of the group, kill only the one it names.
  await Promise.all([["SIGINT", "group"], ["SIGTERM", "group"], ["SIGTERM", "check"], ["SIGHUP", "check"]].map(async ([signal, target]) => {
    const home = tmp(), name = signal + " to the " + target;
    const args = [join(cwd, "scripts/check.mjs")];
    if (target === "check") args.unshift(join(cwd, "observer.mjs"));
    const run = spawn(process.execPath, args, { cwd: home, detached: true, env: { ...process.env, TOOLDRAWER_LOOP_HOME: home, TOOLDRAWER_SCORES_DIR: join(home, "dist") } });
    let out = "", sent = 0;
    run.stdout.on("data", d => {
      out += d;
      const pid = target === "group" ? -run.pid : Number(/check pid (\d+)\n/.exec(out)?.[1]);
      if (!sent && pid && /step runs/.test(out)) { sent = Date.now(); process.kill(pid, signal); }
    });
    run.stderr.on("data", d => { out += d; });
    // The output closes when the last process that can write to it is gone, the step included.
    const [code] = await once(run, "close");
    assert.equal(code, 1, name + "\n" + out);
    if (target === "check") assert.match(out, /observer survived/, name);
    assert.ok(Date.now() - sent < 15000, name + ": the step went on");
    assert.equal([join(home, "dist"), join(home, "scores")].flatMap(readDir).length, 0, name + ": the stopped check was saved as a failed one");
    assert.match(out, new RegExp(`check stopped by ${signal}\\. No score was saved\\.`), name);
  }));
});

const checks = (rs, id) => rs.every(r => gateFor(id).checks.some(p => p.endsWith("*") ? r.check.startsWith(p.slice(0, -1)) : r.check === p));

// One proof per gate. Each returns the records the gate wrote.
const PROOFS = {
  async check() {
    const dir = tmp(), saved = [];
    await assert.rejects(runCheck({ git, dir, log: () => {}, save: c => (saved.push(c), { added: 0, kept: 0 }),
      body: async steps => { await steps.step("build-ui", () => {}); await steps.step("unit-tests", () => {}); await steps.step("add-model", () => { throw Error("boom"); }); } }), /boom/);
    assert.deepEqual(saved, [SHA], "saves the commit's scores even when a step fails");
    const rs = readDir(dir);
    assert.equal(has(rs, "check", "step.unit-tests.passed").verdict, "pass");
    assert.equal(has(rs, "check", "step.add-model.passed").verdict, "fail");
    assert.equal(has(rs, "check", "step.agent-smoke.passed").verdict, "skip", "a step never reached is skip, not pass");
    assert.equal(has(rs, "check", "skipped").value, STEPS.length - 3);
    assert.equal(has(rs, "check", "failed").verdict, "fail");
    return rs;
  },
  "check-fast"() {
    const dir = tmp();
    // One test that reads no page: a build here would replace the page while other tests read it. Without
    // the "./", check:fast would also pick this file, because it names that test, and so start itself for ever.
    const r = node(["scripts/check-fast.mjs", "--direct", "--files", "./tests/pauses.test.mjs"], { TOOLDRAWER_SCORES_DIR: dir });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^Build UI first: no /m);
    const rs = readDir(dir);
    assert.equal(has(rs, "check-fast", "failed").value, 0);
    assert.ok(has(rs, "check-fast", "passed").value >= 1);
    assert.equal(readDir((() => { const d = tmp(); node(["scripts/check-fast.mjs", "--files", "no-such-file.txt", "--dry-run"], { TOOLDRAWER_SCORES_DIR: d }); return d; })()).length, 0,
      "a dry run measures nothing and writes nothing");
    return rs;
  },
  discovery() {
    const dir = tmp();
    assert.equal(node(["tests/discovery-bench.mjs", "--check"], { TOOLDRAWER_SCORES_DIR: dir }).status, 0);
    assert.equal(node(["tests/discovery-bench.mjs", "--check", "--holdout"], { TOOLDRAWER_SCORES_DIR: dir }).status, 0);
    const rs = readDir(dir);
    assert.equal(has(rs, "discovery", "top1_rate").verdict, "pass");
    assert.ok(has(rs, "discovery", "holdout_top1_rate"));
    const none = tmp();
    node(["tests/discovery-bench.mjs", "--no-scores"], { TOOLDRAWER_SCORES_DIR: none });
    assert.equal(readDir(none).length, 0);
    return rs;
  },
  qa() {
    const dir = tmp();
    const r = node(["node_modules/@playwright/test/cli.js", "test", "--config=tests/fixtures/gate-scores/playwright.config.mjs"],
      { TOOLDRAWER_SCORES_DIR: dir, GATE_SCORES_OUT: join(tmp(), "out"), QA_RUN: "" });
    assert.equal(r.status, 1, "the fixture has one failing test\n" + r.stdout + r.stderr);
    const rs = readDir(dir);
    const flow = (metric, tool = null) => has(rs, "qa.transcribe", metric, tool)?.value;
    assert.deepEqual([flow("passed"), flow("failed"), flow("flaky"), flow("skipped")], [2, 1, 1, 1]);
    assert.equal(has(rs, "qa.transcribe", "passed").verdict, "fail", "3 ran, 2 passed");
    assert.deepEqual([flow("passed", "voice"), flow("failed", "voice")], [1, 1], "per tool tag");
    assert.equal(flow("passed", "transcribe"), 2, "the spec file name names a tool too");
    const listed = tmp();
    node(["node_modules/@playwright/test/cli.js", "test", "--list", "--config=tests/fixtures/gate-scores/playwright.config.mjs"], { TOOLDRAWER_SCORES_DIR: listed });
    assert.equal(readDir(listed).length, 0, "--list runs nothing and writes nothing");
    return rs;
  },
  // The runner itself on a saved report: one tool passes on the website and fails in the panel.
  async "qa-required"() {
    const dir = tmp(), results = join(tmp(), "results.json"), log = [];
    const spec = (file, tags, status) => ({ id: file + tags + status, file, line: 1, title: "t", tags, tests: [{ status, annotations: [], results: [{ duration: 5, status: status === "expected" ? "passed" : "failed" }] }] });
    const run = () => { writeFileSync(results, JSON.stringify({ suites: [{ title: "a.spec.mjs", specs: [
      spec("a.spec.mjs", ["voice", "required"], "expected"),
      spec("b.spec.mjs", ["voice", "required", "directory-acceptance"], "unexpected"),
      spec("c.spec.mjs", ["upscale", "directory-acceptance"], "expected"),
    ] }] })); return 1; };
    const code = await requiredMain({ run, results, registry: [{ id: "voice" }], log: m => log.push(m), write: (id, records) => writeGateScores(id, records, { dir }) });
    assert.equal(code, 1);
    const rs = readDir(dir);
    assert.equal(has(rs, "qa-required.voice", "web.passed", "voice").verdict, "pass");
    assert.equal(has(rs, "qa-required.voice", "panel.passed", "voice").verdict, "fail");
    assert.equal(has(rs, "qa-required", "passed").verdict, "fail");
    return rs;
  },
  "voice-qa"() {
    const receipt = { mode: "quick", commit: SHA, dirty: false, started: "2026-12-18T08:00:00.000Z", local: true, cached_weights_configured: true,
      passed: 8, required: 8, signed_in_chatgpt: "unchecked", posthog_delivery: "unchecked", sentry_delivery: "unchecked" };
    const dir = tmp();
    writeGateScores("voice-qa", [...fromVoiceReceipt(receipt),
      failedScore({ check: "voice-qa", tool: "voice", metric: "sweep.passed", unit: "count", better: "higher", git })], { dir });
    const rs = readDir(dir);
    assert.equal(has(rs, "voice-qa", "quick.passed", "voice").verdict, "pass");
    assert.equal(has(rs, "voice-qa", "sweep.passed", "voice").verdict, "fail", "a broken run is recorded as fail");
    return rs;
  },
  "voice-gate"() {
    const dir = tmp(), err = [];
    const code = voiceGateMain(["a.json", "b.json", "c.json"], { git: () => ({ head: SHA, cleanTree: true }), read: () => "{}",
      log: () => {}, error: m => err.push(m), write: records => writeGateScores("voice-gate", records, { dir }) });
    assert.equal(code, 1);
    const rs = readDir(dir);
    assert.equal(has(rs, "voice-gate", "ok", "voice").value, 0);
    assert.ok(has(rs, "voice-gate", "problems", "voice").value > 0);
    return rs;
  },
  async "voice-loop"() {
    const steps = stepRunner("voice-loop", ["check", "quick", "sweep", "bench", "gate"], { git });
    await steps.step("check", () => {});
    await assert.rejects(steps.step("quick", () => { throw Error("x"); }));
    const dir = tmp();
    writeGateScores("voice-loop", steps.records(), { dir });
    const rs = readDir(dir);
    assert.equal(has(rs, "voice-loop", "step.quick.passed").verdict, "fail");
    assert.equal(has(rs, "voice-loop", "step.gate.passed").verdict, "skip");
    return rs;
  },
  fleet() {
    const job = { id: "20261218T120000123Z-1a2b3c4d", suite: "quick", seed: 7, repeat: 1, commit: SHA, dirty: false };
    const results = [{ target: "linux-box", status: "passed", finished: "2026-12-18T12:05:00Z", runs: [{ total: 4, passed: 4, failed: [], missing: [], seed: 7, durationMs: 1000 }] },
      { target: "mac-box", status: "blocked", reason: "ssh refused" }];
    const dir = tmp();
    writeGateScores("fleet", fromFleetSummary({ job, results }), { dir });
    const rs = readDir(dir);
    assert.equal(rs.find(r => r.metric === "host_passed" && r.env.host === "mac-box").verdict, "fail", "a blocked host is a fail");
    return rs;
  },
  "local-package"() {
    const report = { startedAt: "2026-12-18T09:00:00Z", finishedAt: "2026-12-18T09:10:00Z", result: "pass",
      environment: { platform: "darwin", arch: "arm64", node: "v24.1.0" }, perf: [{ key: "cli.version", value: 300, budget: 750 }],
      checks: [{ status: "pass" }, { status: "skip" }] };
    const dir = tmp();
    writeGateScores("local-package", fromLocalPackage(report, { git }), { dir });
    const rs = readDir(dir);
    assert.equal(has(rs, "local-package", "checks_skipped").value, 1);
    return rs;
  },
  "mcp-perf"() {
    const report = { schema: 1, meta: { sha: SHA.slice(0, 10), dirty: false, date: "2026-12-18T11:00:00.000Z", config: { rates: [1] } },
      moduleInit: { medianMs: 120.5 } };
    const dir = tmp();
    writeGateScores("mcp-perf", fromMcpPerf(report, { commit: SHA }), { dir });
    return readDir(dir);
  },
  bench() {
    const report = { utc: "2026-12-18T10:00:00.000Z", head: SHA, dirty: false,
      results: [{ task: "voice", id: "kokoro", coldBytes: 2000, firstMs: 1500, medianMs: 600, scores: [{ name: "s0", wer: { edits: 0, count: 8, rate: 0 } }] },
        { task: "cutout", id: "ormbg", error: "deadline" }] };
    const dir = tmp();
    writeGateScores("bench", fromBench(report), { dir });
    const rs = readDir(dir);
    assert.equal(has(rs, "bench.cutout", "completed", "cutout").verdict, "fail");
    return rs;
  },
  // The runner's own comparison on saved results: two surfaces agree, one never saved.
  async parity() {
    const out = tmp();
    writeFileSync(join(out, "cli.txt"), "[00:00] Welcome aboard.");
    writeFileSync(join(out, "local-mcp.txt"), "[00:00] Welcome aboard.\n");
    const report = { cases: [await compareCase({ tool: "youtube", surfaces: ["web", "cli", "local-mcp"] }, out)] };
    const dir = tmp();
    writeGateScores("parity", parityScores(report, { git }), { dir });
    const rs = readDir(dir);
    assert.equal(has(rs, "parity.youtube", "cli:local-mcp.match", "youtube").verdict, "pass");
    assert.equal(has(rs, "parity.youtube", "web:cli.match", "youtube").verdict, "fail", "a surface that saved nothing fails");
    assert.equal(has(rs, "parity", "pairs_failed").value, 2);
    // Bad arguments stop the runner before it starts anything or writes a record.
    const logs = [];
    assert.equal(await parityMain(["--port", "80"], { log: l => logs.push(l), write: () => assert.fail("no records") }), 2);
    assert.equal(await parityMain(["--port", "9379", "--tools", "no-such-tool"], { log: l => logs.push(l), write: () => assert.fail("no records") }), 2);
    return rs;
  },
  release() {
    const dir = tmp(), store = tmp(), lines = [];
    const gate = () => ({ ok: false, refused: "no-baseline", allowed: false, failing: [], rows: [], missingRequired: [], counts: { base: 0, head: 3 }, lines: ["no baseline"] });
    assert.throws(() => requireScores(SHA, { gate, save: () => {}, log: l => lines.push(l),
      write: (id, records, opts) => writeGateScores(id, records, { ...opts, dir, store }) }), /score gate \(no-baseline\)/);
    const rs = readDir(dir);
    assert.equal(has(rs, "release", "score_gate").verdict, "fail");
    assert.equal(readDir(store).length, rs.length, "release records are saved to the durable store");
    return rs;
  },
};

test("every gate in GATES has a proof here", () => {
  assert.deepEqual(Object.keys(PROOFS).sort(), GATES.map(g => g.id).sort());
});

for (const g of GATES) {
  test(`gate ${g.id} writes score records`, async () => {
    const proof = PROOFS[g.id];
    assert.ok(proof, `add a proof for ${g.id}`);
    const rs = await proof();
    assert.ok(rs.length > 0, `${g.id} wrote no records`);
    assert.ok(checks(rs, g.id), `${g.id} wrote only its own checks`);
    rs.forEach(validateScore);
  });
}

test("qa adapter: a JSON report gives the same counts as the live reporter, all-skipped is skip", () => {
  const report = { suites: [{ title: "e2e-audio.spec.mjs", specs: [], suites: [{ title: "transcribe", specs: [
    { file: "e2e-audio.spec.mjs", tags: [], tests: [{ status: "unexpected", results: [{ duration: 5 }] }] }] }, { title: "group", specs: [
    { file: "e2e-audio.spec.mjs", tags: ["@voice"], tests: [{ status: "expected", results: [{ duration: 10 }] }, { status: "skipped", results: [] }] },
    { file: "perf/voice-loop.spec.mjs", tags: [], tests: [{ status: "skipped", results: [] }] }] }] }] };
  const tests = qaTestsFromReport(report, new Map([["voice", "voice"], ["transcribe", "transcribe"]]));
  assert.deepEqual(tests.map(t => t.flow), ["e2e-audio", "e2e-audio", "e2e-audio", "perf:voice-loop"]);
  assert.deepEqual(tests.map(t => t.tools), [["transcribe"], ["voice"], ["voice"], []], "a describe titled \"group\" names nothing");
  const rs = fromQaTests(tests, { git, at: "2026-12-18T00:00:00.000Z" });
  assert.equal(has(rs, "qa.e2e-audio", "passed", "voice").value, 1);
  assert.equal(has(rs, "qa.e2e-audio", "failed", "transcribe").value, 1, "a describe titled with a tool id names it");
  assert.equal(has(rs, "qa.perf:voice-loop", "passed").verdict, "skip");
  assert.throws(() => fromQaTests([{ flow: "x", outcome: "weird", duration_ms: 1 }], { git }), /unknown outcome/);
  assert.ok(!JSON.stringify(rs).includes("group"), "titles stay out of records");
});
