// Run node scripts/new-tool/day.mjs --brief brief.json (or --mock for the built-in example).
// JSON fields: outcome, model (owner/name), metadata (saved model API object),
// id, title, sentence (short action), accepts, input and output (extensions).
// For a reviewed offline trial add --trial /absolute/trial-folder and supply
// revision, check and limit in the brief in place of metadata. The trial needs
// intake, rights, baseline, checks and origins JSON from the new-tool skill.
// Example: {"outcome":"Editors need labels to sort notes.","model":"example/labels",
// "metadata":{"id":"example/labels","sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
// "id":"label-note","title":"Label Note","sentence":"Label a note.","accepts":"text","input":"txt","output":"txt"}
// For a utility without weights, omit model and metadata and explicitly supply
// "modelFree":true,"dependencies":["FFmpeg","ffprobe"] (use [] for none).
// This previews the base scaffold only. Dependencies are labels, never commands.
// Add --proof /absolute/folder to compare exports you already saved and draft private
// launch copy with the measured gaps. See proof.mjs for the files it reads.
// Default prints a plan only. Add --run --workspace /absolute/new-folder outside Git
// to screen offline, preview and save private evidence. Repeat with --resume instead
// of --run after interruption. --trial and --mock test a disposable copy only.
// Exit 2 for a review stop, 1 for failure. No downloads, live checks or publishing.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "../args.mjs";
import { fileBrief, matchBrief } from "../../.agents/skills/new-tool/scripts/brief.mjs";
import { fileTrial } from "../../.agents/skills/new-tool/scripts/file-trial.mjs";
import { copyFixture, fixtureKey } from "../../.agents/skills/new-tool/scripts/fixture.mjs";
import { assertNoRightsHold } from "../../.agents/skills/new-tool/scripts/rights-hold.mjs";
import { preflightTool } from "./preflight.mjs";
import { checkProof, launchDraft } from "./proof.mjs";
import { fileGuide } from "./templates.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const example = {
  outcome: "Editors need a saved category to sort notes without rereading each one.",
  model: "example/labels", id: "label-note", title: "Label Note",
  sentence: "Label a note and save the category.", accepts: "text", input: "txt", output: "txt",
  metadata: { id: "example/labels", sha: "a".repeat(40), private: false, gated: false,
    cardData: { license: "mit" }, pipeline_tag: "text-classification",
    siblings: [{ rfilename: "model.onnx", size: 1200 }, { rfilename: "LICENSE", size: 120 }] },
};
const json = value => JSON.stringify(value, null, 2) + "\n";
const hash = value => createHash("sha256").update(value).digest("hex");
const read = path => {
  assert(lstatSync(path).isFile(), "Expected a regular file");
  return readFileSync(path, "utf8");
};

function generatorKey() {
  const files = ["scripts/new-tool.mjs", "scripts/add-model.mjs"];
  for (const folder of ["scripts/new-tool", ".agents/skills/new-tool/scripts"]) {
    for (const name of readdirSync(join(root, folder)).sort()) {
      if (name.endsWith(".mjs") && !name.endsWith(".test.mjs")) files.push(join(folder, name));
    }
  }
  return hash(json(files.map(file => [file, hash(read(join(root, file)))])));
}

function workspace(path, resume) {
  assert(path && isAbsolute(path) && basename(resolve(path)) !== ".git", "Use an absolute workspace outside Git");
  const dir = join(realpathSync(dirname(resolve(path))), basename(resolve(path)));
  for (let parent = dir; ; parent = dirname(parent)) {
    assert(!existsSync(join(parent, ".git")), "Keep the workspace outside Git");
    if (parent === dirname(parent)) break;
  }
  if (!resume) mkdirSync(dir, { mode: 0o700 });
  const stat = lstatSync(dir);
  assert(stat.isDirectory() && !(stat.mode & 0o077) && stat.uid === process.getuid(), "Expected a private directory");
  return dir;
}

function skill(name, args, cwd = root) {
  const result = spawnSync(process.execPath, [join(root, ".agents/skills/new-tool/scripts", name + ".mjs"), ...args],
    { cwd, encoding: "utf8", timeout: 120000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
  if (result.error) throw result.error;
  if (result.status !== 0 && !(name === "intake" && result.status === 2 && result.stdout)) {
    throw Error(name + " failed: " + result.stderr.slice(0, 1500));
  }
  return result.stdout;
}

// Never execute a saved patch, a trial script or a workspace checkout.
// Generate from the trusted source tree, then keep only the diff and receipts.
async function contractProof(dir, id, args) {
  const temp = mkdtempSync(join(dir, "rehearsal-"));
  const copy = join(temp, "after");
  try {
    const before = join(temp, "before");
    copyFixture(root, before);
    cpSync(before, copy, { recursive: true, verbatimSymlinks: true });
    skill("scaffold", args, copy);
    const test = `tests/${id}-contract.test.mjs`;
    const output = execFileSync(process.execPath, ["--test", "--test-reporter=tap", test],
      { cwd: copy, encoding: "utf8", timeout: 60000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.match(output, /^# pass 2$/m, "Both generated contracts must run");
    assert.match(output, /^# skipped 0$/m, "A skipped contract needs review");
    const report = await preflightTool(copy, id);
    assert.equal(report.ready, false, "A draft cannot be release-ready");
    const diff = spawnSync("git", ["diff", "--no-index", "--binary", "--no-ext-diff", "--no-prefix", "before", "after"],
      { cwd: temp, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    assert.equal(diff.status, 1, diff.error?.message ?? diff.stderr);
    assert(diff.stdout.includes("after/" + test));
    return { "scaffold.patch": diff.stdout, "preflight.json": json(report),
      "tests.json": json({ test, scope: "generated contracts", inference: "unverified", output }) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// Never run code from a saved workspace. Only the fresh, fixed skill fixture
// is loaded by preflight. Retain exports and receipts without its dependency link.
async function mockProof(dir) {
  const temp = mkdtempSync(join(dir, "trial-"));
  try {
    const [copy, ...checks] = skill("smoke", [temp]).trim().split("\n");
    assert.equal(dirname(copy), temp);
    assert.deepEqual(JSON.parse(read(join(copy, "fixture.json"))), example.metadata);
    const file = name => read(join(copy, name));
    const cli = file("note-label-note.txt"), stdio = file("stdio.txt");
    assert.equal(cli, "fruit");
    assert.equal(stdio, cli);
    const batch = JSON.parse(file("resumed.json"));
    assert.equal(batch.succeeded, 99);
    assert.equal(batch.failed, 1);
    assert.equal(batch.firstFailure.reason, "empty_input");
    assert(batch.skipped > 0);
    const report = await preflightTool(copy, example.id);
    assert.equal(report.ready, false);
    return { "cli.txt": cli, "stdio.txt": stdio, "input.txt": file("note.txt"),
      "tests.json": json({ synthetic: true, checks, succeeded: batch.succeeded, failed: batch.failed,
        reused: batch.skipped, expectedFailure: batch.firstFailure.reason }),
      "preflight.json": json(report) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function run(options) {
  const { mock, brief, resume, trial, proof } = options;
  assert(Boolean(mock) !== Boolean(brief), "Choose --brief or --mock");
  assert(!(resume && options.run), "Choose --run or --resume");
  const raw = mock ? json(example) : read(brief);
  const data = JSON.parse(raw);
  const { outcome, model, metadata, id, title, sentence, accepts, input, output } = data;
  const { modelFree = false, dependencies } = data;
  assert(trial === undefined || (!mock && !modelFree && isAbsolute(trial)), "Use --trial /absolute/folder with a model brief");
  assert(proof === undefined || (!mock && modelFree === true), "Use --proof /absolute/folder with a model-free brief");
  if (brief) assertNoRightsHold(brief);
  assert(typeof modelFree === "boolean", "modelFree must be a boolean");
  const file = !mock && fileBrief(data, { requireReview: !!(trial || proof) });
  const guide = file && !modelFree && fileGuide(file).guide;
  const fields = [id, title, sentence, accepts, input, output];
  for (const value of [outcome, ...fields]) {
    assert(typeof value === "string" && value.trim() && !value.startsWith("-") && !value.includes("\0"), "Invalid brief field");
  }
  if (modelFree) {
    assert(!Object.hasOwn(data, "model") && !Object.hasOwn(data, "metadata"),
      "A model-free brief must omit both model and metadata");
    assert(Array.isArray(dependencies) && dependencies.every(value =>
      typeof value === "string" && value.trim() && !/[\r\n\0]/.test(value)),
      "List local dependencies as names, or use [] for none");
  } else if (!trial) {
    matchBrief(data, { model, revision: metadata?.sha });
  }
  const reviewed = trial && await fileTrial(trial, data);
  if (proof) assertNoRightsHold(join(proof, "proof.json"));
  const proven = proof && checkProof(proof, file);
  const plan = { mode: mock ? "synthetic" : modelFree ? "model-free" : trial ? "rehearsal" : "preview",
    stages: ["intake", "scaffold", mock || trial ? "tests" : proof ? "exports" : "test-plan", "docs", "demo", "release"],
    ready: false, publishing: "on hold" };
  if (!options.run && !resume) return { ...plan, dryRun: true };

  const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  assert.equal(revision.status, 0, "Cannot identify checkout");
  const key = hash(json([plan, raw, revision.stdout, generatorKey(), reviewed?.basis ?? proven, (reviewed || proven) && fixtureKey(root)]));
  const dir = workspace(options.workspace, resume);
  const path = name => join(dir, name);
  const save = (name, value) => {
    const temp = path(randomUUID());
    writeFileSync(temp, value, { flag: "wx", mode: 0o600 });
    renameSync(temp, path(name));
  };
  if (resume) {
    assert.equal(read(path("run.key")), key, "Brief, trial evidence or checkout changed. Start a fresh workspace");
    assert.equal(hash(read(path("brief.json"))), hash(raw), "Saved brief changed");
  } else {
    save("brief.json", raw);
    save("run.key", key);
  }
  const state = { ...plan, completed: [], reused: [] };
  const checkpoint = () => save("status.json", json(state));
  let reusable = resume;
  async function stage(name, files, build) {
    state.current = name;
    checkpoint();
    const receipt = name + ".receipt.json";
    const fingerprint = () => json({ key, hashes: files.map(file => hash(read(path(file)))) });
    if (reusable && existsSync(path(receipt)) && files.every(file => existsSync(path(file))) &&
        read(path(receipt)) === fingerprint()) {
      state.reused.push(name);
    } else {
      reusable = false;
      const result = await build();
      for (const file of files) save(file, result[file]);
      save(receipt, fingerprint());
    }
    state.completed.push(name);
    checkpoint();
  }
  try {
    assert(!lstatSync(path("rights-hold.json"), { throwIfNoEntry: false }), "Rights hold present");
    await stage("intake", metadata ? ["intake.json", "metadata.json"] : ["intake.json"], () => {
      if (modelFree) return { "intake.json": json({ id, modelFree, dependencies, status: "declared",
        rights: "unverified" }) };
      if (reviewed) return { "intake.json": json(reviewed.intake) };
      const source = json(metadata);
      const temp = path(randomUUID());
      writeFileSync(temp, source, { flag: "wx", mode: 0o600 });
      try {
        const result = skill("intake", [model, "--fixture", temp]);
        const intake = JSON.parse(result);
        assert(intake.model === model && intake.revision === metadata.sha);
        return { "intake.json": result, "metadata.json": source };
      } finally {
        rmSync(temp, { force: true });
      }
    });
    const intake = JSON.parse(read(path("intake.json")));
    const pinned = reviewed?.intake.revision ?? metadata?.sha;
    if (intake.status !== (modelFree ? "declared" : reviewed?.intake.status ?? "candidate")) {
      state.blocked = "Inspect " + intake.status + " findings in intake.json before scaffolding";
    } else {
      const args = trial
        ? [join(trial, "intake.json"), "--brief", path("brief.json"), "--origins", join(trial, "origins.json")]
        : [path("intake.json"), ...(file ? ["--brief", path("brief.json")] : fields)];
      await stage("scaffold", ["preview.txt"], () => ({
        "preview.txt": modelFree
          ? execFileSync(process.execPath, [join(root, "scripts/new-tool.mjs"), id, "--title", title,
            "--does", sentence, "--accepts", accepts, "--model", "No model", "--no-download", "--dry-run"],
            { cwd: root, encoding: "utf8", timeout: 120000 })
          : skill("scaffold", args),
      }));
      if (mock) {
        await stage("tests", ["cli.txt", "stdio.txt", "input.txt", "tests.json", "preflight.json"], () => mockProof(dir));
      } else if (reviewed) {
        state.blocked = "Review scaffold.patch, implement the model adapter and verify actual exports before handoff";
        await stage("tests", ["scaffold.patch", "tests.json", "preflight.json"],
          () => contractProof(dir, id, [...args, "--apply", "--evidence", join(trial, "checks.json")]));
      } else if (proven) {
        state.blocked = "Review dependency rights, the disclosed gaps and launch.md before applying";
        await stage("exports", ["exports.json", "preflight.json"], async () => {
          const report = await preflightTool(root, id);
          assert.equal(report.ready, false, "A draft cannot be release-ready");
          return { "exports.json": json(proven), "preflight.json": json(report) };
        });
      } else if (modelFree) {
        state.blocked = "Review dependency rights and verify local exports before applying";
        await stage("test-plan", ["test-plan.json"], () => ({
          "test-plan.json": json({ status: "unverified", outcome, dependencies,
            checks: ["Review local dependencies, licenses and behavior when a dependency is missing.",
              "Reopen a typical export and compare it to a reference. Reject a hard negative without saving.",
              "Verify CLI, stdio, batch resume and overwrite refusal.",
              "Check the website and chat export and audit events separately."],
            guide: "docs/tool-quality.md" }),
        }));
      } else {
        state.blocked = "Review rights and qualify two CPU cases with .agents/skills/new-tool before applying";
        await stage("test-plan", ["test-plan.json"], () => ({ "test-plan.json": json({ status: "unverified", outcome,
          checks: ["Freeze a typical input and a hard negative before tuning.",
            "Compare both CPU exports to references and a model-off baseline.",
            "Reopen CLI, stdio and batch exports. Check overwrite refusal and resume.",
            "Check the website and chat export and audit events separately."],
          guide: "docs/tool-quality.md" }) }));
      }
      await stage("docs", ["guide.txt", ...(guide ? ["seo.json"] : []), ...(proven ? ["launch.md"] : [])], () => ({
        ...(proven && { "launch.md": launchDraft(file, proven, dependencies) }),
        ...(guide && { "seo.json": json({ status: "draft", path: "/" + id, ...guide }) }),
        "guide.txt": [mock ? "Synthetic rehearsal" : "Draft for review", title, outcome, sentence,
          "Input: " + input, "Save as: " + output,
          modelFree ? "Local dependencies: " + (dependencies.join(", ") || "none") : "Model: " + model + " @ " + pinned,
          ...(file ? [file.check, file.limit] : []),
          "Check the exported file against both the expected result and a hard negative."].join("\n") + "\n",
      }));
      await stage("demo", ["demo.json"], () => ({
        "demo.json": json(mock ? { synthetic: true, input: read(path("input.txt")), expected: "fruit",
          cli: read(path("cli.txt")), stdio: read(path("stdio.txt")), negative: "A chair → other (batch)" }
          : proven ? { status: "exports compared", outcome, input, output, cases: proven.cases.map(({ name, outcome: result }) => ({ name, result })) }
          : { status: "planned", outcome, input, output, missing: "Reviewed examples and reopened exports" }),
      }));
    }
    await stage("release", ["release.json"], () => ({
      "release.json": json({ ...plan, ...(modelFree ? { modelFree, dependencies } : { model, revision: pinned }),
        intake: intake.status,
        evidence: [...state.completed], checkout: revision.stdout.trim(), blocker: state.blocked, preflight: mock || trial || proof ? "preflight.json" : undefined,
        ...(reviewed && { checked: ["frozen rights record", "local pins and recorded CPU comparison", "generated contracts"] }),
        ...(proven && { candidate: proven.candidate, checked: ["saved exports against expected files"] }),
        unverified: ["rights judgment", proven ? "files beyond these examples" : modelFree ? "local export quality" : "independent CPU quality", "implementation", "browser and device QA",
          "host acceptance", "telemetry delivery", "human review", "full checks"] }),
    }));
    state.current = null;
    checkpoint();
    if (state.blocked) process.exitCode = 2;
    return state;
  } catch (error) {
    state.failed = error.message;
    checkpoint();
    throw error;
  }
}

if (isMain(import.meta)) {
  const options = readArgs(null, import.meta, {
    brief: { type: "string" }, trial: { type: "string" }, proof: { type: "string" }, workspace: { type: "string" }, mock: { type: "boolean" },
    run: { type: "boolean" }, resume: { type: "boolean" },
  });
  try { console.log(json(await run(options))); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
