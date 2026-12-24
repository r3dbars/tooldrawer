// Ways a proof run could report a pass, or a caught mutation, that the feature did not earn.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { main } from "../scripts/proof/run.mjs";
import { validateProof, check } from "../scripts/proof/contract.mjs";

const RUN = resolve(dirname(fileURLToPath(import.meta.url)), "../scripts/proof/run.mjs");
const quiet = () => {};
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });

// A tiny Git repo with one feature (`node feature.mjs` prints 42) and an ignored generated file,
// plus a folder of proofs that exercise it from ctx.root.
function setup(proofs) {
  const base = mkdtempSync(join(os.tmpdir(), "td-proof-hard-"));
  made.push(base);
  const repo = join(base, "repo");
  mkdirSync(repo);
  writeFileSync(join(repo, "feature.mjs"), "// the answer\nconsole.log(String(6 * 7));\n");
  writeFileSync(join(repo, ".gitignore"), "generated.txt\n");
  const g = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe", env: { ...process.env,
    GIT_AUTHOR_NAME: "Proof", GIT_AUTHOR_EMAIL: "proof@example.com", GIT_COMMITTER_NAME: "Proof", GIT_COMMITTER_EMAIL: "proof@example.com" } });
  g("init", "-q");
  g("add", ".");
  g("-c", "commit.gpgsign=false", "commit", "-q", "-m", "base");
  writeFileSync(join(repo, "generated.txt"), "built\n");
  const proofDir = join(base, "proofs");
  mkdirSync(proofDir);
  for (const [id, body] of Object.entries(proofs)) writeFileSync(join(proofDir, id + ".mjs"), body);
  const home = join(base, "home");
  process.env.TOOLDRAWER_LOOP_HOME = home;
  return { base, repo, proofDir, outBase: join(base, "out"), home };
}

const report = s => {
  const [stamp] = readdirSync(s.outBase);
  return JSON.parse(readFileSync(join(s.outBase, stamp, "report.json"), "utf8"));
};

// Runs the feature from ctx.root and reads its real output.
const feature = `import { spawnSync } from "node:child_process";
const answer = root => spawnSync(process.execPath, ["feature.mjs"], { cwd: root, encoding: "utf8" }).stdout.trim();`;

function proofFile(id, { mutations, body }) {
  return `${feature}
import { existsSync } from "node:fs";
import { join } from "node:path";
export const proof = { id: "${id}", title: "${id}", mutations: ${JSON.stringify(mutations)},
  async run(ctx) { ${body} } };`;
}

const breakIt = { id: "break", describe: "Answers 41", patch: [{ file: "feature.mjs", find: "6 * 7", replace: "6 * 7 - 1" }] };
const noOp = { id: "comment-only", describe: "Only changes a comment", patch: [{ file: "feature.mjs", find: "// the answer", replace: "// an answer" }] };

test("check() fails a truthy stand-in for a boolean", () => {
  assert.equal(check("exit code is 0", 1, 0, 1).pass, false);
  assert.equal(check("string", "false", true, "false").pass, false);
  assert.equal(check("object", {}, true, {}).pass, false);
  assert.match(check("exit code is 0", 1, 0, 1).name, /not a boolean/);
  assert.equal(check("ok", true, 1, 1).pass, true);
});

test("a patch mutation that breaks the feature is caught, with the checks it failed", async () => {
  const s = setup({ good: proofFile("good", { mutations: [breakIt],
    body: `const a = answer(ctx.root); return { checks: [{ name: "answer is 42", pass: a === "42", expected: "42", observed: a }] };` }) });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 0);
  const m = report(s).proofs[0].mutations[0];
  assert.equal(m.outcome, "caught");
  assert.deepEqual(m.new_failures, ["answer is 42"]);
  assert.deepEqual(m.failed_checks, ["answer is 42"]);
});

test("a scratch worktree missing an ignored file is infrastructure, not a caught mutation", async () => {
  // The proof also needs generated.txt, which is ignored by Git and so absent from every scratch
  // worktree. The mutation only edits a comment: whatever fails, it is not the mutation's doing.
  const s = setup({ gen: proofFile("gen", { mutations: [noOp],
    body: `const a = answer(ctx.root); const g = existsSync(join(ctx.root, "generated.txt"));
      return { checks: [{ name: "generated file present", pass: g, expected: true, observed: g },
        { name: "answer is 42", pass: a === "42", expected: "42", observed: a }] };` }) });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 1);
  const r = report(s).proofs[0];
  assert.equal(r.verdict, "pass");
  assert.equal(r.control.verdict, "fail");
  assert.equal(r.mutations[0].caught, false);
  assert.equal(r.mutations[0].outcome, "infrastructure");
});

test("a mutation that fails only a check that fails anyway is not caught", async () => {
  const s = setup({ flaky: proofFile("flaky", { mutations: [noOp],
    body: `const a = answer(ctx.root); return { checks: [{ name: "always broken", pass: false, expected: 1, observed: 0 },
      { name: "answer is 42", pass: a === "42", expected: "42", observed: a }] };` }) });
  assert.equal(await main(["--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 1);
  const m = report(s).proofs[0].mutations[0];
  assert.equal(m.caught, false);
  assert.equal(m.outcome, "infrastructure");
  assert.deepEqual(m.failed_checks, ["always broken"]);
});

test("a mutation that leaves the file unparsable is invalid, not caught", async () => {
  const syntax = { id: "syntax", describe: "Breaks the syntax", patch: [{ file: "feature.mjs", find: "String(6 * 7)", replace: "String(6 * 7" }] };
  const s = setup({ parse: proofFile("parse", { mutations: [syntax],
    body: `const a = answer(ctx.root); return { checks: [{ name: "answer is 42", pass: a === "42", expected: "42", observed: a }] };` }) });
  assert.equal(await main(["--mutate-only"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 1);
  const m = report(s).proofs[0].mutations[0];
  assert.equal(m.caught, false);
  assert.equal(m.outcome, "invalid");
  assert.match(m.error, /unparsable/);
});

test("a mutation run that throws is infrastructure, and an env mutation is compared with the clean run", async () => {
  const s = setup({ env: `export const proof = { id: "env", title: "env", mutations: [
      { id: "crash", describe: "Setup fails", env: { CRASH: "1" } },
      { id: "flip", describe: "Feature flag off", env: { FLIP: "1" } }],
    async run(ctx) { if (ctx.env.CRASH) throw Error("build failed");
      return { checks: [{ name: "flag", pass: !ctx.env.FLIP, expected: "on", observed: ctx.env.FLIP ? "off" : "on" }] }; } };` });
  assert.equal(await main(["--mutate-only"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 1);
  const r = report(s).proofs[0];
  assert.equal(r.baseline.verdict, "pass");
  assert.deepEqual(r.mutations.map(m => m.outcome), ["infrastructure", "caught"]);
});

test("an environment check marked infra never catches a mutation, and --mutate-only reuses a stored clean run", async () => {
  // The mutation breaks only the environment check (as a deploy mid-run would): not caught.
  const s = setup({ dev: `export const proof = { id: "dev", title: "dev", mutations: [
      { id: "env-only", describe: "Breaks the environment", env: { MOVED: "1" } },
      { id: "real", describe: "Breaks the output", env: { BROKEN: "1" } }],
    async run(ctx) { return { checks: [
      { name: "release unchanged", pass: !ctx.env.MOVED, expected: "same", observed: ctx.env.MOVED ? "moved" : "same", infra: true },
      { name: "output", pass: !ctx.env.BROKEN, expected: "ok", observed: ctx.env.BROKEN ? "blank" : "ok" }] }; } };` });
  assert.equal(await main([], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 0);
  const lines = [];
  assert.equal(await main(["--mutate-only"], { log: l => lines.push(l), proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 1);
  const stamps = readdirSync(s.outBase).sort();
  const r = JSON.parse(readFileSync(join(s.outBase, stamps.at(-1), "report.json"), "utf8")).proofs[0];
  assert.equal(r.baseline.stored, stamps[0], "the clean run from a moment ago is the baseline");
  assert.match(lines.join("\n"), /stored clean run/);
  assert.deepEqual(r.mutations.map(m => m.outcome), ["infrastructure", "caught"]);
  assert.equal(r.mutations[0].reason, "only environment checks failed");
});

test("a proof that blocks the event loop is killed on timeout, along with what it started, and its slot is freed", async () => {
  const s = setup({ hang: `import { spawn } from "node:child_process";
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    export const proof = { id: "hang", title: "hang", needs: ["slot"], async run(ctx) {
      const c = spawn("sleep", ["60"], { stdio: "ignore" });
      writeFileSync(join(ctx.outDir, "grandchild.pid"), String(c.pid));
      for (;;) {}
    } };` });
  const slots = join(s.base, "locks");
  const cli = `import { main } from ${JSON.stringify(RUN)};
    process.exitCode = await main(["--timeout-min", "0.03"], { log: () => {}, proofDir: ${JSON.stringify(s.proofDir)}, outBase: ${JSON.stringify(s.outBase)}, root: ${JSON.stringify(s.repo)} });`;
  const started = Date.now();
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", cli], { encoding: "utf8", timeout: 30000,
    env: { ...process.env, TOOLDRAWER_SLOT_HOME: s.base, TOOLDRAWER_LOOP_HOME: s.home } });
  assert.equal(r.signal, null, "the runner itself hung");
  assert.equal(r.status, 1);
  assert.ok(Date.now() - started < 20000);
  const row = report(s).proofs[0];
  assert.match(row.error, /Timed out/);
  assert.deepEqual(readdirSync(slots), [], "slot still held");
  const pid = Number(readFileSync(join(s.outBase, readdirSync(s.outBase)[0], "hang", "grandchild.pid"), "utf8"));
  const runs = () => { try { return process.kill(pid, 0); } catch { return false; } };
  for (const deadline = Date.now() + 5000; runs() && Date.now() < deadline;) await new Promise(r => setTimeout(r, 50));
  assert.equal(runs(), false, "the proof's own child process is still running");
});

for (const [how, status] of [["the time limit", 1], ["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) test(`${how} ends a browser proof and its local server, starts no other proof and frees the slot`, async () => {
  const s = setup({ browser: `import { spawnSync } from "node:child_process";
    export const proof = { id: "browser", title: "browser", needs: ["slot"], async run(ctx) { spawnSync(process.execPath, ["runner.mjs"], { cwd: ctx.root, stdio: "inherit" }); } };`,
    next: `export const proof = { id: "next", title: "next", async run() { console.log("next runs"); } };` });
  // Like Playwright: it starts its server in a process group of its own and closes it on SIGINT only.
  writeFileSync(join(s.repo, "runner.mjs"), `import { spawn } from "node:child_process";
    const server = spawn(process.execPath, ["-e", "console.log('server ' + process.pid); setTimeout(() => {}, 30000)"], { stdio: "inherit", detached: true });
    process.on("SIGINT", () => { server.kill(); process.exit(); });`);
  const args = status === 1 ? ["--only", "browser", "--timeout-min", "0.03"] : [];
  const run = spawn(process.execPath, ["--input-type=module", "-e", `import { main } from ${JSON.stringify(RUN)};
    process.exitCode = await main(${JSON.stringify(args)}, { proofDir: ${JSON.stringify(s.proofDir)}, outBase: ${JSON.stringify(s.outBase)}, root: ${JSON.stringify(s.repo)} });`],
  { env: { ...process.env, TOOLDRAWER_SLOT_HOME: s.base, TOOLDRAWER_LOOP_HOME: s.home } });
  let out = "", server, started;
  run.stderr.on("data", d => { out += d; if (!server && (server = Number(out.match(/server (\d+)/)?.[1]))) { started = Date.now(); if (status !== 1) run.kill(how); } });
  const [code] = await once(run, "close");
  assert.equal(code, status, out);
  assert.ok(Date.now() - started < 15000, "the runner waited for the server's own end");
  assert.doesNotMatch(out, /next runs/);
  assert.deepEqual(readdirSync(join(s.base, "locks")), [], "slot still held");
  await new Promise(r => setTimeout(r, 300));
  assert.throws(() => process.kill(server, 0), "the local server is still running");
});

test("a proof's console output does not corrupt --json on stdout", () => {
  const s = setup({ chatty: `export const proof = { id: "chatty", title: "chatty", async run() {
    console.log("progress: halfway"); return { checks: [{ name: "x", pass: true, expected: 1, observed: 1 }] }; } };` });
  const cli = `import { main } from ${JSON.stringify(RUN)};
    process.exitCode = await main(["--json"], { log: () => {}, proofDir: ${JSON.stringify(s.proofDir)}, outBase: ${JSON.stringify(s.outBase)}, root: ${JSON.stringify(s.repo)} });`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", cli], { encoding: "utf8", timeout: 30000, env: { ...process.env, TOOLDRAWER_LOOP_HOME: s.home } });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).verdict, "pass");
});

test("a partial run says which proofs it left out", async () => {
  const ok = id => `export const proof = { id: "${id}", title: "${id}", async run() { return { checks: [{ name: "x", pass: true, expected: 1, observed: 1 }] }; } };`;
  const s = setup({ one: ok("one"), two: ok("two") });
  assert.equal(await main(["--skip", "two"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 0);
  const r = report(s);
  assert.deepEqual(r.skipped, ["two"]);
  const [stamp] = readdirSync(s.outBase);
  assert.match(readFileSync(join(s.outBase, stamp, "report.md"), "utf8"), /Not run: two/);
  // A forgotten id list is an error, not "run everything".
  assert.equal(await main(["--only"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 2);
  assert.equal(await main(["--only", "--mutate"], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo }), 2);
});

test("a report folder that cannot be written stops the run and says so", { skip: process.getuid?.() === 0 && "needs a folder this user cannot write to" }, t => {
  const lock = dir => { mkdirSync(dir, { recursive: true }); chmodSync(dir, 0o500); t.after(() => chmodSync(dir, 0o700)); };
  for (const [name, prepare] of [["the kept reports", s => lock(join(s.home, "proofs"))], ["the loop home", s => lock(s.home)],
    ["a loop home that is a file", s => writeFileSync(s.home, "")], ["dist/proof", s => lock(s.outBase)]]) {
    const s = setup({ one: `export const proof = { id: "one", title: "one", async run() { return { checks: [] }; } };` });
    prepare(s);
    const cli = `import { main } from ${JSON.stringify(RUN)};
      process.exitCode = await main([], { proofDir: ${JSON.stringify(s.proofDir)}, outBase: ${JSON.stringify(s.outBase)}, root: ${JSON.stringify(s.repo)} });`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", cli], { encoding: "utf8", timeout: 10000, killSignal: "SIGKILL" });
    assert.equal(r.signal, null, name + ": the runner looped");
    assert.match(r.stderr, /^Could not write the report: E[A-Z]+: .*\n$/, name);
    assert.equal(r.status, 2, name);
  }
});

test("two runs started in the same second keep both reports", async () => {
  const ok = `export const proof = { id: "one", title: "one", async run() { return { checks: [{ name: "x", pass: true, expected: 1, observed: 1 }] }; } };`;
  const s = setup({ one: ok });
  const codes = await Promise.all([1, 2].map(() => main([], { log: quiet, proofDir: s.proofDir, outBase: s.outBase, root: s.repo })));
  assert.deepEqual(codes, [0, 0]);
  const kept = readdirSync(join(s.home, "proofs"));
  assert.equal(kept.length, 2);
  for (const f of kept) assert.equal(JSON.parse(readFileSync(join(s.home, "proofs", f), "utf8")).verdict, "pass");
});

test("a mutation may not patch the proof, the runner or a path outside the repo", () => {
  const p = file => ({ id: "x", title: "x", run() {}, mutations: [{ id: "m", describe: "d", patch: [{ file, find: "a", replace: "b" }] }] });
  assert.throws(() => validateProof(p("scripts/proof/proofs/x.mjs")), /patch the feature/);
  assert.throws(() => validateProof(p("scripts/proof/contract.mjs")), /patch the feature/);
  assert.throws(() => validateProof(p("../elsewhere.mjs")), /patch the feature/);
  assert.throws(() => validateProof(p("/etc/hosts")), /patch the feature/);
  assert.ok(validateProof(p("scripts/loop/triage.mjs")));
});

test("the proof page does not count a stale pass as current", async () => {
  const { summarize, render } = await import("../scripts/proof/page.mjs");
  const row = (verdict, caught) => ({ id: "old", title: "Old proof", verdict, checks: [{ name: "x", pass: verdict === "pass", expected: 1, observed: 1 }], ms: 1000,
    mutations: [{ id: "m", describe: "breaks it", caught, outcome: caught ? "caught" : "infrastructure", reason: "only checks that also fail without the mutation failed" }] });
  const reports = [{ v: 1, stamp: "2026-11-01T000000Z", started_at: "2026-11-01T00:00:00Z", commit: "abc", proofs: [row("pass", true)] }];
  const html = render(summarize(reports), { generatedAt: "2026-12-18T00:00:00Z" });
  assert.doesNotMatch(html, /All 1 proofs pass/);
  assert.match(html, /0 of 1 proofs pass/);
  assert.match(html, /Stale pass/);
  const fresh = render(summarize(reports), { generatedAt: "2026-11-02T00:00:00Z" });
  assert.match(fresh, /All 1 proofs pass/);
  const infra = render(summarize([{ ...reports[0], proofs: [row("pass", false)] }]), { generatedAt: "2026-11-02T00:00:00Z" });
  assert.match(infra, /Not caught \(infrastructure\)/);
});
