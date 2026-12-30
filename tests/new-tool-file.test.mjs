import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { preflightTool } from "../scripts/new-tool/preflight.mjs";
import { REPO, auditEnv, runNode, setupTrialFixture } from "./new-tool-trial-fixture.mjs";

function reviewedTrial(t) {
  const fixture = setupTrialFixture(t);
  const { repo, trialDir, id, intake } = fixture;
  const path = name => join(trialDir, name);
  const { model, revision, outcome } = JSON.parse(readFileSync(intake));
  const data = { model, revision, outcome, id, title: "Tag Note", accepts: "text", input: "txt", output: "json",
    sentence: "Tag a note and export a JSON label.", check: "Check the suggested label against the note.",
    limit: "Choose one short English note." };
  const brief = path("brief.json");
  writeFileSync(brief, JSON.stringify(data));
  const skill = name => join(repo, ".agents/skills/new-tool/scripts", name + ".mjs");
  const manifest = path("origins.json");
  const pins = runNode(join(repo, "scripts/add-model.mjs"), [model, "--revision", revision, "--files", "model.onnx",
    "--from", trialDir, "--manifest", manifest, "--out", path("packed")], { cwd: repo });
  assert.equal(pins.status, 0, pins.out);
  const pack = runNode(skill("trial"), ["pack", trialDir], { cwd: repo });
  assert.equal(pack.status, 0, pack.out);
  return { ...fixture, data, path, brief, manifest, skill };
}

test("file brief binds both frozen cases, protects generated files and rolls back a failed refresh", t => {
  const { repo, trialDir, id, intake, data, path, brief, manifest, skill } = reviewedTrial(t);
  // The label generator scans every source pin. Supply its complete input for byte-for-byte undo.
  for (const rel of ["scripts/edit-video-runtime.mjs", "scripts/qa/telemetry-coverage.mjs", "scripts/loop/contracts.mjs",
    "scripts/loop/qa-run.mjs", "scripts/posthog-scope.mjs", "src", "packages/tooldrawer/test/install-skill.test.mjs",
    "packages/tooldrawer/test/mcp-stdio.test.mjs", "packages/tooldrawer/test/suite-video-probe.mjs"])
    cpSync(join(REPO, rel), join(repo, rel), { recursive: true });
  symlinkSync(join(REPO, "packages/tooldrawer/node_modules"), join(repo, "packages/tooldrawer/node_modules"), "dir");
  const run = (...args) => runNode(skill("scaffold"), args, { cwd: repo });
  const apply = [intake, "--brief", brief, "--origins", manifest, "--apply", "--evidence", path("checks.json")];
  const target = rel => join(repo, rel);
  const read = rel => readFileSync(target(rel), "utf8");
  const catalog = "packages/tooldrawer/src/catalog.mjs";
  const file = `tests/${id}-contract.test.mjs`;
  const stdio = "packages/tooldrawer/test/mcp-stdio.test.mjs", beforeStdio = read(stdio);
  const matrix = read("tests/qa-matrix.test.mjs");
  const original = read(catalog);
  for (const change of [{ model: "example/wrong" }, { revision: "b".repeat(40) }, { check: undefined },
    { outcome: "Something else" }, { metadata: { id: data.model, sha: data.revision, gated: true } },
    { input: "md" }, { output: "csv", sentence: "Save a CSV." }]) {
    writeFileSync(brief, JSON.stringify({ ...data, ...change }));
    assert.notEqual(run(...apply).status, 0);
    assert.equal(read(catalog), original);
    assert(!existsSync(target(file)));
  }
  writeFileSync(brief, JSON.stringify(data));
  for (const args of [[...apply, "--dry-run"], [...apply, "--remove"], apply.slice(0, -2), [intake, "--brief", brief, "--apply", ...apply.slice(-2)]]) {
    assert.notEqual(run(...args).status, 0);
    assert.equal(read(catalog), original);
  }
  const labels = "src/telemetry/model-labels.js", old = read(labels);
  const script = "scripts/model-labels.mjs", refresh = read(script);
  writeFileSync(target(script), refresh + '\nthrow Error("Interrupted model labels");\n');
  assert.match(run(...apply).out, /Interrupted model labels/);
  assert.equal(read(labels), old);
  assert.equal(read(catalog), original);
  assert(!existsSync(target(file)));
  writeFileSync(target(script), refresh);
  const made = run(...apply);
  assert.equal(made.status, 0, made.out);
  assert.match(read("src/guides.js"), /Tag a note \(JSON\)/);
  assert.match(read("src/tools/drawers.js"), /accept: "\.txt",\s+pick: "Choose TXT"/);
  assert(read("packages/tooldrawer/src/cli.mjs").includes(data.check));
  assert(read("packages/tooldrawer/src/mcp-file-tools.mjs").includes(data.limit));
  assert(!read(file).includes(trialDir));
  assert.equal(read("tests/qa-matrix.test.mjs"), matrix);
  assert(!read(stdio).includes(trialDir));
  const title = "runs tag_note on a synthetic TXT";
  assert(read(stdio).includes(`it("${title}"`));
  const runExport = (input = "", expected = "") =>
    runNode("--test", ["--test-reporter=tap", "--test-name-pattern=" + title, stdio], { cwd: repo,
      env: auditEnv(path("empty-cache"), { NODE_TEST_CONTEXT: undefined, TD_TRIAL_INPUT: input, TD_TRIAL_EXPECTED: expected, TD_TRIAL_SCORER: "" }) });
  const missing = runExport();
  assert.equal(missing.status, 1, missing.out);
  assert.match(missing.out, /Set TD_TRIAL_INPUT and TD_TRIAL_EXPECTED/);
  // Exercise the actual generated stdio test with a deterministic offline adapter.
  const adapter = `packages/tooldrawer/src/tools/${id}.mjs`, pending = read(adapter);
  writeFileSync(target(adapter), pending.replace('throw new ToolError("Model adapter pending.");',
    `return Buffer.from(JSON.stringify({ tag: "fruit" }) + "\\n");`));
  const wrong = runExport(path("case0-in.txt"), path("case1-exp.json"));
  assert.equal(wrong.status, 1, wrong.out);
  assert.match(wrong.out, /Export differs from the synthetic reference/);
  const right = runExport(path("case0-in.txt"), path("case0-exp.json"));
  assert.equal(right.status, 0, right.out);
  assert.match(right.out, /# pass 1\b/);
  writeFileSync(target(adapter), pending);
  // A per-tool manifest has no entry in the legacy flat preparation table.
  // Coverage must find the generated pins even with all downloads disabled.
  const cache = path("coverage-cache");
  mkdirSync(cache);
  const probe = () => runNode("--input-type=module", ["-e", `
    import { coverageCache } from "./scripts/qa/telemetry-coverage-cli.mjs";
    const { missing } = await coverageCache("${id}", process.env.TOOLDRAWER_CACHE_DIR);
    process.stdout.write(String(missing.length));`],
  { cwd: repo, env: auditEnv(cache, { QA_MODEL_CACHE: "1", QA_MODEL_DIR: cache }) });
  assert.equal(probe().out, "1");
  const { pins } = JSON.parse(readFileSync(path("rights.json")));
  cpSync(pins[0].file, join(cache, pins[0].sha256 + ".bin"));
  assert.equal(probe().out, "0");
  const handoffs = runNode("--test", ["--test-name-pattern=hands its saved path|covers all", "packages/tooldrawer/test/cli-workflows.test.mjs",
    "packages/tooldrawer/test/install-skill.test.mjs"], { cwd: repo, env: auditEnv(null, { NODE_TEST_CONTEXT: undefined }) });
  assert.equal(handoffs.status, 0, handoffs.out);
  assert.match(handoffs.out, /pass 4\b/);
  const applied = read(catalog);
  assert.notEqual(run(...apply).status, 0);
  assert.equal(read(catalog), applied);
  for (const rel of [file, `src/tools/${id}/origins.json`, `packages/tooldrawer/src/shared/${id}-origins.json`]) {
    const text = read(rel);
    writeFileSync(target(rel), text + "\n");
    assert.match(run("--remove", id).out, /Refusing to delete edited/);
    assert.equal(read(catalog), applied);
    writeFileSync(target(rel), text);
  }
  const removed = run("--remove", id);
  assert.equal(removed.status, 0, removed.out);
  assert(!existsSync(target(file)));
  assert.equal(read(catalog), original);
  assert.equal(read(labels), old);
  assert.equal(read(stdio), beforeStdio);
});

test("file trials reject unreviewed delivery changes and holds on linked source evidence", t => {
  const { trialDir, path, brief, manifest } = reviewedTrial(t);
  const dry = () => runNode(join(REPO, "scripts/new-tool/day.mjs"), ["--trial", trialDir, "--brief", brief], { cwd: REPO });
  const pins = readFileSync(manifest, "utf8");
  for (const [change, reason] of [
    [pin => { pin.mirror = true; }, /mirror/i],
    [pin => { pin.files["model.onnx"].gzip = 1; }, /gzip/i],
    [pin => {
      const { bytes, parts, sha256 } = pin.files["model.onnx"];
      pin.files["model.onnx"].compact = { bytes, parts, sha256, decoded: "0".repeat(64) };
    }, /compact/i],
  ]) {
    const altered = JSON.parse(pins);
    change(Object.values(altered)[0]);
    writeFileSync(manifest, JSON.stringify(altered, null, 2) + "\n");
    const blocked = dry();
    assert.equal(blocked.status, 1, blocked.out);
    assert.match(blocked.out, reason);
  }
  writeFileSync(manifest, pins);
  const checks = JSON.parse(readFileSync(path("checks.json")));
  mkdirSync(path("linked"));
  symlinkSync(checks.qualityEvidence, path("linked/report.md"));
  writeFileSync(path("linked/rights-hold.json"), "");
  writeFileSync(path("checks.json"), JSON.stringify({ ...checks, qualityEvidence: path("linked/report.md") }));
  assert.match(dry().out, /Rights hold/);
  rmSync(path("linked/rights-hold.json"));
  assert.equal(dry().status, 0);
});

test("preflight never passes a missing or empty response snapshot", async t => {
  const { repo, id } = setupTrialFixture(t);
  const snapshot = join(repo, "tests/fixtures/mcp-responses.json");
  mkdirSync(dirname(snapshot), { recursive: true });
  rmSync(snapshot, { force: true });
  for (const value of [null, ""]) {
    if (value !== null) writeFileSync(snapshot, value);
    const report = await preflightTool(repo, id);
    const check = report.checks.find(c => c.id === "snapshot");
    assert.equal(check.status, "blocked");
    assert.match(JSON.stringify(check), /snapshot is missing or empty/);
  }
});

test("daily rehearsal checks evidence again on resume and rebuilds a damaged patch from trusted sources", t => {
  const { trialDir, id, path, brief, manifest } = reviewedTrial(t);
  const workspace = path("private");
  const artifact = name => join(workspace, name);
  const read = name => JSON.parse(readFileSync(artifact(name)));
  const run = (...mode) => runNode(join(REPO, "scripts/new-tool/day.mjs"),
    ["--trial", trialDir, "--brief", brief, "--workspace", workspace, ...mode], { cwd: REPO });
  const pins = readFileSync(manifest, "utf8");
  const broken = JSON.parse(pins);
  Object.values(broken)[0].files["model.onnx"].parts[0] = Buffer.alloc(32).toString("base64");
  writeFileSync(manifest, JSON.stringify(broken, null, 2) + "\n");
  assert.match(run("--run").out, /part hashes/);
  assert(!existsSync(workspace));
  writeFileSync(manifest, pins);
  assert.equal(run().status, 0);
  assert(!existsSync(workspace));
  const result = run("--run");
  assert.equal(result.status, 2, result.out);
  const plan = read("status.json");
  assert.deepEqual(plan.completed, plan.stages);
  assert.equal(read("release.json").ready, false);
  assert.equal(read("demo.json").status, "planned");
  assert.match(read("tests.json").output, /# pass 2\b/);
  assert.equal(read("tests.json").inference, "unverified");
  const checks = read("preflight.json").checks;
  assert.equal(checks.find(c => c.id === "snapshot").status, "blocked");
  const patch = readFileSync(artifact("scaffold.patch"), "utf8");
  assert(patch.includes("tests/" + id + "-contract.test.mjs"));
  assert(!patch.includes(trialDir));
  assert(!existsSync(join(REPO, "src/tools/" + id + ".js")));
  assert(!readdirSync(workspace).some(s => s.startsWith("rehearsal-")));
  const resume = () => run("--resume");
  assert.equal(resume().status, 2);
  assert.deepEqual(read("status.json").reused, plan.stages);
  writeFileSync(path("rights-hold.json"), "unreadable");
  assert.match(resume().out, /Rights hold/);
  rmSync(path("rights-hold.json"));
  const weights = path("model.onnx");
  const original = readFileSync(weights);
  writeFileSync(weights, Buffer.alloc(original.length));
  assert.match(resume().out, /Stale pin/);
  writeFileSync(weights, original);
  writeFileSync(artifact("scaffold.patch"), "corrupt");
  rmSync(artifact("tests.json"));
  const repaired = resume();
  assert.equal(repaired.status, 2, repaired.out);
  assert.deepEqual(read("status.json").reused, ["intake", "scaffold"]);
  assert.equal(readFileSync(artifact("scaffold.patch"), "utf8"), patch);
  writeFileSync(path("quality.md"), "Different quality record for this fixture.");
  assert.match(resume().out, /evidence or checkout changed/);
});
