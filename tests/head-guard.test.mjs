// A run that outlives its HEAD must not leave clean-looking scores. A gate process starts on one
// commit, the checkout moves to another while it runs, then it writes: every record about either
// commit must come out dirty, so the release gate and clean comparisons ignore it.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { headGuard, score } from "../scripts/loop/contracts.mjs";

const contracts = pathToFileURL(join(import.meta.dirname, "../scripts/loop/contracts.mjs")).href;
const gates = pathToFileURL(join(import.meta.dirname, "../scripts/loop/gate-scores.mjs")).href;

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "head-guard-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "bench@example.com");
  git("config", "user.name", "Bench Runner");
  writeFileSync(join(dir, "a.txt"), "one\n");
  git("add", "."); git("commit", "-q", "-m", "one");
  const first = git("rev-parse", "HEAD");
  writeFileSync(join(dir, "a.txt"), "two\n");
  git("commit", "-q", "-am", "two");
  const second = git("rev-parse", "HEAD");
  git("checkout", "-q", first);
  return { dir, git, first, second };
}

// Start a gate-like child in the repo, optionally move HEAD while it waits, then let it write.
async function run(how, { move }) {
  const r = repo();
  const out = join(r.dir, "out");
  const body = how === "gate"
    ? `const { writeGateScores } = await import(${JSON.stringify(gates)});
       const { score } = await import(${JSON.stringify(contracts)});
       writeGateScores("check", [score({ check: "check", metric: "passed", value: 1, unit: "count", better: "higher" })], { dir: ${JSON.stringify(out)} });`
    : `const { appendScores, score } = await import(${JSON.stringify(contracts)});
       appendScores([score({ check: "check-fast", metric: "passed", value: 1, unit: "count", better: "higher" })], { dir: ${JSON.stringify(out)} });`;
  const src = `await import(${JSON.stringify(contracts)});
    process.stdout.write("ready\\n");
    process.stdin.once("data", async () => { ${body} process.exit(0); });`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", src], { cwd: r.dir, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", d => { stderr += d; });
  await new Promise(res => child.stdout.once("data", res));
  if (move) r.git("checkout", "-q", r.second);
  child.stdin.write("go\n");
  const code = await new Promise(res => child.on("exit", res));
  const records = readdirSync(out).flatMap(f => readFileSync(join(out, f), "utf8").trim().split("\n").map(l => JSON.parse(l)));
  rmSync(r.dir, { recursive: true, force: true });
  return { code, stderr, records, ...r };
}

for (const how of ["appendScores", "gate"]) {
  test(`${how}: HEAD moved during the run marks every record dirty and warns`, async () => {
    const { code, stderr, records } = await run(how, { move: true });
    assert.equal(code, 0);
    assert.ok(records.length > 0);
    for (const r of records) assert.equal(r.dirty, true, "a run that straddled a HEAD move must not write clean records");
    assert.match(stderr, /HEAD moved/);
  });

  test(`${how}: a run on a checkout that stays put writes clean records`, async () => {
    const { code, stderr, records, first } = await run(how, { move: false });
    assert.equal(code, 0);
    for (const r of records) { assert.equal(r.dirty, false); assert.equal(r.commit, first); }
    assert.doesNotMatch(stderr, /HEAD moved/);
  });
}

test("headGuard leaves records for other commits alone", () => {
  const git = { commit: "c".repeat(40), dirty: false };
  const rec = score({ check: "bench.ocr", metric: "cer", value: 0.01, unit: "ratio", better: "lower", git });
  const { records, moved } = headGuard([rec], { start: "a".repeat(40), now: "b".repeat(40) });
  assert.equal(moved, false);
  assert.equal(records[0].dirty, false);
  const mine = { ...rec, commit: "b".repeat(40) };
  assert.equal(headGuard([mine], { start: "a".repeat(40), now: "b".repeat(40) }).records[0].dirty, true);
  assert.equal(headGuard([mine], { start: "b".repeat(40), now: "b".repeat(40) }).records[0].dirty, false);
});
