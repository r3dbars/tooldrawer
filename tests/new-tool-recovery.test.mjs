// Isolated safety and recovery regressions for the new-tool skill automation:
// scaffold.mjs (atomic apply, undo, cross-checkout checks, scoped connectors sync),
// trial.mjs (partial JSON recovery, idempotent pack, per-surface resume, stale-commit guard),
// prove-local.mjs (per-surface CLI/stdio/batch resume, sibling external dir guard),
// review.mjs (partial shrink.json), smoke.mjs (sibling external dir guard),
// and scaffolded-tool batch resume + 0-byte lock recovery.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DISCOVERY_SETS, HELD_OUT_SETS } from "./discovery-sets.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const COPY_FILES = [
  "AGENTS.md", "package.json", "LICENSE",
  "scripts/args.mjs", "scripts/new-tool.mjs", "scripts/new-tool/art.mjs", "scripts/new-tool/plan.mjs", "scripts/new-tool/preflight.mjs", "scripts/new-tool/templates.mjs",
  "scripts/add-model.mjs", "scripts/sync-cli-shared.mjs", "scripts/model-labels.mjs",
  "scripts/check-fast.mjs", "scripts/bench/tool-metrics.mjs",
  "src/tools/drawers.js", "src/tools/limits.js", "src/tools/registry.js", "src/tools/studio.js",
  "src/tools/examples.js", "src/tools/model-files.json", "src/tools/delivery-policy.js", "src/tools/kokoro-voices.js", "src/tools/phonon-voice-ids.js",
  "src/guides.js", "src/examples.js", "src/website.js", "src/connectors.js", "src/ui/model-note.js",
  "src/worker/mcp.js", "src/worker/event-schema.js", "src/worker/local-events.js", "src/worker/catalog.js",
  "src/telemetry/vocab.js", "src/telemetry/model-labels.js", "src/telemetry/fallback.js", "src/telemetry/scrub.js",
  "tests/discovery-sets.mjs", "tests/catalog.test.mjs", "tests/mcp-smoke.mjs", "tests/mcp-client.mjs",
  "tests/model-bench.test.mjs", "tests/qa/embedded.spec.mjs",
  "packages/tooldrawer/package.json", "packages/tooldrawer/LICENSE", "packages/tooldrawer/bin/tooldrawer.mjs",
  "README.md", "public/install.html", "src/edition.js", "src/worker/install-md.js", "src/worker/discovery.js",
  "scripts/build-agent-skills.mjs", "scripts/qa-matrix.mjs", "scripts/qa/telemetry-coverage-cli.mjs", "scripts/connector-acceptance.mjs",
  ".github/workflows/local-package.yml", "packages/tooldrawer/test/cli-workflows.test.mjs", "packages/tooldrawer/test/receipt.test.mjs",
  "tests/qa-matrix.test.mjs", "tests/loopback-model-delivery.test.mjs", "tests/model-download.test.mjs",
];
const COPY_DIRS = ["public/.well-known/agent-skills", ".agents/skills/new-tool/scripts", "packages/tooldrawer/src"];

function makeRepoCopy(t, prefix, { linkPackageDeps = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const rel of COPY_FILES) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO, rel), dest);
  }
  for (const rel of COPY_DIRS) {
    cpSync(join(REPO, rel), join(dir, rel), { recursive: true });
  }
  if (linkPackageDeps) {
    const srcMods = join(REPO, "packages/tooldrawer/node_modules");
    if (existsSync(srcMods)) symlinkSync(srcMods, join(dir, "packages/tooldrawer/node_modules"), "dir");
  }
  return dir;
}

function makeExtDir(t, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function auditEnv(cacheDir, extra = {}) {
  return {
    ...process.env,
    TOOLDRAWER_DIAGNOSTICS: "audit",
    TOOLDRAWER_QA_RUN: randomUUID().replaceAll("-", "").slice(0, 10),
    ...(cacheDir ? { TOOLDRAWER_CACHE_DIR: cacheDir } : {}),
    ...extra,
  };
}

function runNode(scriptPath, args, { cwd, env, timeout = 30000 } = {}) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd, env: env ?? auditEnv(), encoding: "utf8", timeout,
  });
  return { ...res, out: (res.stdout ?? "") + (res.stderr ?? "") };
}

function writeQualificationEvidence(extDir, id, model = "example/demo-model", revision = "a".repeat(40)) {
  const put = (name, data) => {
    const p = join(extDir, name);
    writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    return p;
  };
  const digest = (p) => sha(readFileSync(p));
  const intake = put("intake.json", {
    model, revision, source: `https://huggingface.co/api/models/${model}?blobs=true`,
    card: `https://huggingface.co/${model}/tree/${revision}`,
    license: "mit", terms: {}, notices: [], graphs: [{ file: "model.onnx", bytes: 128, tensors: [], graphBytes: 128 }],
    external: [], support: [], blocked: [], review: [], status: "candidate",
  });
  const terms = put("LICENSE.txt", "MIT License synthetic fixture text");
  const license = put("license.json", {
    model, revision, card: `https://huggingface.co/${model}/tree/${revision}`,
    file: terms, licenseSha256: digest(terms),
    terms: "Permissive MIT use and redistribution verified",
    dependencies: "No external tokenizer or non-MIT weights required",
    trainingData: "Synthetic public dataset cleared for testing",
    flags: [], resolutions: [],
  });
  const weights = put("model.onnx", "synthetic-onnx-weight-bytes-v1");
  const input = put("input.txt", "raw input text");
  const expected = put("expected.json", '{"label":"ok"}\n');
  const output = put("output.json", '{"label":"ok"}\n');
  const modelOff = put("model-off.json", '{"label":"baseline"}\n');
  const quality = put("quality.md", "Synthetic quality comparison notes");
  const cpu = put("cpu.json", {
    model, revision, id, backend: "cpu", elapsedMs: 12,
    input, expected, inputSha256: digest(input), outputSha256: digest(output),
    licenseSha256: digest(license), modelFile: weights, modelSha256: digest(weights),
  });
  const checks = put("checks.json", {
    model, revision, id, rights: "pass", cpu: "pass",
    licenseEvidence: license, cpuEvidence: cpu, outputEvidence: output,
    modelOff, qualityEvidence: quality, gaps: "synthetic fixture",
  });
  return { intake, checks };
}

test("untouched skill scaffold reserves independent requests, blocks discovery and undoes exactly", (t) => {
  const root = makeRepoCopy(t, "sc-fresh-");
  const id = "tag-note";
  const { intake, checks } = writeQualificationEvidence(makeExtDir(t, "sc-fresh-ev-"), id);
  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const contents = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile()).map(e => [join(e.parentPath, e.name), sha(readFileSync(join(e.parentPath, e.name)))]));
  const before = contents();
  const r = runNode(scaffold, [intake, id, "Tag Note", "Tag a note and save JSON labels.",
    "text", "txt", "json", "--apply", "--evidence", checks], { cwd: root });
  assert.equal(r.status, 0, r.out);
  for (const set of Object.keys(DISCOVERY_SETS)) {
    const rows = JSON.parse(readFileSync(join(root, "tests", set, id + ".json"), "utf8"));
    if (set === "queries") assert.equal(rows.length, 10);
    else assert.deepEqual(rows, [], set);
  }
  const fresh = contents();
  const check = runNode(join(REPO, "scripts/new-tool.mjs"), [id, "--preflight", "--json", "--root", root], { cwd: root });
  assert.equal(check.status, 1, check.out);
  const discovery = JSON.parse(check.stdout).checks.find(c => c.id === "discovery");
  assert.equal(discovery.status, "blocked");
  for (const set of HELD_OUT_SETS) assert.ok(discovery.details.some(d => d.file.includes(set) && /held-out/.test(d.message)));
  assert.deepEqual(contents(), fresh);
  const undo = runNode(scaffold, ["--remove", id], { cwd: root });
  assert.equal(undo.status, 0, undo.out);
  assert.deepEqual(contents(), before);
});

test("scaffold.mjs preserves undo headers, syncs connectors.js scoped, refuses rerun, and cleanly --removes", (t) => {
  const root = makeRepoCopy(t, "sc-undo-");
  const ext = makeExtDir(t, "sc-ev-");
  const id = "tag-note";
  const { intake, checks } = writeQualificationEvidence(ext, id);

  // Preexisting edit in an UNRELATED shared file must not be touched by scaffold.
  const unrelatedPath = join(root, "packages/tooldrawer/src/shared/fallback.js");
  const unrelatedBefore = "// KEEP UNRELATED USER EDIT\n" + readFileSync(unrelatedPath, "utf8");
  writeFileSync(unrelatedPath, unrelatedBefore);
  const drawersBefore = readFileSync(join(root, "src/tools/drawers.js"), "utf8");
  const websiteBefore = readFileSync(join(root, "src/website.js"), "utf8");
  const pkgConnBefore = readFileSync(join(root, "packages/tooldrawer/src/shared/connectors.js"), "utf8");

  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const applied = runNode(scaffold, [
    intake, id, "Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
  ], { cwd: root });
  assert.equal(applied.status, 0, applied.out);

  // Header preserved, connectors synced, unrelated shared file untouched.
  const panel = readFileSync(join(root, `src/tools/${id}.js`), "utf8");
  assert.match(panel, /^\/\/ Generated by scripts\/new-tool\.mjs\./);
  assert.match(panel, /\/\/ scaffold options: /);
  assert.equal(readFileSync(join(root, "src/connectors.js"), "utf8"), readFileSync(join(root, "packages/tooldrawer/src/shared/connectors.js"), "utf8"));
  assert.equal(readFileSync(unrelatedPath, "utf8"), unrelatedBefore);

  // Rerun refuses cleanly.
  const rerun = runNode(scaffold, [
    intake, id, "Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
  ], { cwd: root });
  assert.notEqual(rerun.status, 0);

  // Editing adapter causes plain --remove to refuse and preserve edits.
  const adapterPath = join(root, `packages/tooldrawer/src/tools/${id}.mjs`);
  const origAdapter = readFileSync(adapterPath, "utf8");
  writeFileSync(adapterPath, origAdapter + "// user work\n");
  const refused = runNode(scaffold, ["--remove", id], { cwd: root });
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /Refusing to delete edited scaffold file/);
  assert.equal(readFileSync(adapterPath, "utf8"), origAdapter + "// user work\n");

  // Revert edit and verify plain --remove restores the checkout cleanly.
  writeFileSync(adapterPath, origAdapter);
  const removed = runNode(scaffold, ["--remove", id], { cwd: root });
  assert.equal(removed.status, 0, removed.out);
  assert.equal(existsSync(join(root, `src/tools/${id}.js`)), false);
  assert.equal(existsSync(adapterPath), false);
  assert.equal(readFileSync(join(root, "src/tools/drawers.js"), "utf8"), drawersBefore);
  assert.equal(readFileSync(join(root, "src/website.js"), "utf8"), websiteBefore);
  assert.equal(readFileSync(join(root, "packages/tooldrawer/src/shared/connectors.js"), "utf8"), pkgConnBefore);
});

test("scaffold.mjs preflights writability and rolls back atomically on read-only target, and preserves anchor guard", (t) => {
  const root = makeRepoCopy(t, "sc-atomic-");
  const ext = makeExtDir(t, "sc-atomic-ev-");
  const id = "mid-crash";
  const { intake, checks } = writeQualificationEvidence(ext, id);
  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");

  const drawersBefore = readFileSync(join(root, "src/tools/drawers.js"), "utf8");
  const websiteBefore = readFileSync(join(root, "src/website.js"), "utf8");
  const indexBefore = readFileSync(join(root, "packages/tooldrawer/src/index.mjs"), "utf8");
  const mcpServerPath = join(root, "packages/tooldrawer/src/mcp-server.mjs");

  chmodSync(mcpServerPath, 0o444);
  t.after(() => { try { chmodSync(mcpServerPath, 0o644); } catch {} });

  const failed = runNode(scaffold, [
    intake, id, "Mid Crash", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
  ], { cwd: root });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /EACCES|permission denied/i);

  // Zero split-brain edits: Phase A, Phase B, and Phase C are all untouched!
  assert.equal(existsSync(join(root, `src/tools/${id}.js`)), false);
  assert.equal(existsSync(join(root, `packages/tooldrawer/src/tools/${id}.mjs`)), false);
  assert.equal(readFileSync(join(root, "src/tools/drawers.js"), "utf8"), drawersBefore);
  assert.equal(readFileSync(join(root, "src/website.js"), "utf8"), websiteBefore);
  assert.equal(readFileSync(join(root, "packages/tooldrawer/src/index.mjs"), "utf8"), indexBefore);

  // Restoring permissions allows clean apply on rerun.
  chmodSync(mcpServerPath, 0o644);
  const ok = runNode(scaffold, [
    intake, id, "Mid Crash", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
  ], { cwd: root });
  assert.equal(ok.status, 0, ok.out);

  // Preserve existing anchor guard on broken local-events.js.
  const root2 = makeRepoCopy(t, "sc-guard-");
  const lePath = join(root2, "src/worker/local-events.js");
  writeFileSync(lePath, readFileSync(lePath, "utf8").replace('"upscale","cutout"', '"cutout","upscale"'));
  const guardBefore = readFileSync(join(root2, "src/tools/drawers.js"), "utf8");
  const { intake: in2, checks: ch2 } = writeQualificationEvidence(makeExtDir(t, "sc-gev-"), "clean-fail");
  const resGuard = runNode(join(root2, ".agents/skills/new-tool/scripts/scaffold.mjs"), [
    in2, "clean-fail", "Clean Fail", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", ch2,
  ], { cwd: root2 });
  assert.notEqual(resGuard.status, 0);
  assert.match(resGuard.stderr, /Check anchor in src\/worker\/local-events\.js/);
  assert.equal(readFileSync(join(root2, "src/tools/drawers.js"), "utf8"), guardBefore);
  assert.equal(existsSync(join(root2, "src/tools/clean-fail.js")), false);
});

test("--remove takes out only the exact npx row an older scaffold wrote", (t) => {
  const root = makeRepoCopy(t, "sc-npx-");
  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const id = "tag-note";
  const files = ["src/connectors.js", "packages/tooldrawer/src/shared/connectors.js"].map((file) => join(root, file));
  const read = () => files.map((file) => readFileSync(file, "utf8"));
  const clean = read();
  const { intake, checks } = writeQualificationEvidence(makeExtDir(t, "sc-npx-ev-"), id);
  const applied = runNode(scaffold, [intake, id, "Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks], { cwd: root });
  assert.equal(applied.status, 0, applied.out);
  const scaffolded = readFileSync(files[0], "utf8");
  const put = (row) => { for (const file of files) writeFileSync(file, scaffolded.replace('  upscale: "npx', () => row + '  upscale: "npx')); };
  const input = "./" + /tooldrawer tag-note (\S+) -o/.exec(readFileSync(join(root, "packages/tooldrawer/src/catalog.mjs"), "utf8"))[1];
  const generated = `  "tag-note": "npx -y tooldrawer tag-note ${input} -o result.json --json",\n`;

  for (const row of [
    generated.replace(" --json", " --json --quiet"),
    generated.replace("result.json", "labels.json"),
    generated.replace("\n", " // checked by hand\n"),
    '  "tag-note": \'npx -y tooldrawer tag-note ./mine.txt -o mine.json\',\n',
    generated + generated.replace(input, "./other.txt"),
  ]) {
    put(row);
    const edited = read();
    const refused = runNode(scaffold, ["--remove", id], { cwd: root });
    assert.notEqual(refused.status, 0, row);
    assert.match(refused.out, /npx command for "tag-note" was added or edited by hand/);
    assert.deepEqual(read(), edited);
    assert.ok(existsSync(join(root, "packages/tooldrawer/src/tools/tag-note.mjs")), "nothing else was removed");
  }
  put(generated);
  const removed = runNode(scaffold, ["--remove", id], { cwd: root });
  assert.equal(removed.status, 0, removed.out);
  assert.deepEqual(read(), clean);
});

test("two scaffolded tools come off in either order and leave every file as it was", (t) => {
  const root = makeRepoCopy(t, "sc-two-");
  for (const rel of ["scripts/edit-video-runtime.mjs", "src/tools/model-storage.js"]) cpSync(join(REPO, rel), join(root, rel));
  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const tree = () => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name)).sort()
    .map((full) => [full.slice(root.length + 1), readFileSync(full, "utf8")]));
  const changed = (before) => {
    const now = tree();
    return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((file) => before[file] !== now[file]);
  };
  const tools = {
    "tag-note": ["Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json"],
    "tint-photo": ["Tint Photo", "Tint a photo and save a PNG copy.", "image", "png", "png"],
  };
  const add = (id) => {
    const ext = makeExtDir(t, "sc-two-ev-");
    const model = "example/" + id;
    const { intake, checks } = writeQualificationEvidence(ext, id, model);
    const pins = join(ext, "pins.json");
    const packed = runNode(join(root, "scripts/add-model.mjs"), [model, "--revision", "a".repeat(40), "--files", "model.onnx",
      "--from", ext, "--manifest", pins, "--out", join(ext, "packed")], { cwd: root });
    assert.equal(packed.status, 0, packed.out);
    const r = runNode(scaffold, [intake, id, ...tools[id], "--origins", pins, "--apply", "--evidence", checks], { cwd: root });
    assert.equal(r.status, 0, r.out);
  };
  const remove = (id) => {
    const r = runNode(scaffold, ["--remove", id], { cwd: root });
    assert.equal(r.status, 0, r.out);
  };
  // This copy leaves out some model pins, so list the labels of the ones it has.
  assert.equal(runNode(join(root, "scripts/model-labels.mjs"), [], { cwd: root }).status, 0);
  const clean = tree();
  add("tag-note");
  const first = tree();
  assert.ok(Object.keys(clean).filter((file) => clean[file] !== first[file]).length > 30, "the scaffold edits its lists");
  add("tint-photo");
  remove("tint-photo");
  assert.deepEqual(changed(first), []);
  add("tint-photo");
  remove("tag-note");
  remove("tint-photo");
  assert.deepEqual(changed(clean), []);
});

test("scaffold.mjs checks target checkout (cwd) instead of script checkout and blocks duplicates", (t) => {
  const scriptRepo = makeRepoCopy(t, "sc-script-");
  const targetRepo = makeRepoCopy(t, "sc-target-");
  const ext = makeExtDir(t, "sc-dup-ev-");
  const id = "echo-tag";
  const { intake, checks } = writeQualificationEvidence(ext, id);

  const catPath = join(targetRepo, "packages/tooldrawer/src/catalog.mjs");
  writeFileSync(
    catPath,
    readFileSync(catPath, "utf8").replace(
      '  Object.freeze({\n    id: "upscale",',
      `  Object.freeze({ id: "${id}", cliName: "${id}", mcpName: "echo_tag", title: "Preexisting Echo" }),\n  Object.freeze({\n    id: "upscale",`,
    ),
  );
  const webPath = join(targetRepo, "src/website.js");
  writeFileSync(
    webPath,
    readFileSync(webPath, "utf8").replace('  upscale: "Image Upscaler",', `  "${id}": "Preexisting Echo",\n  upscale: "Image Upscaler",`),
  );
  const catBefore = readFileSync(catPath, "utf8");
  const webBefore = readFileSync(webPath, "utf8");

  const scaffold = join(scriptRepo, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const res = runNode(scaffold, [
    intake, id, "Echo Tag", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
  ], { cwd: targetRepo });
  assert.notEqual(res.status, 0);
  assert.match(res.out, /Local name in use|already used/);
  assert.equal(readFileSync(catPath, "utf8"), catBefore);
  assert.equal(readFileSync(webPath, "utf8"), webBefore);
});

function setupTrialFixture(t, { withScaffoldedTool = false } = {}) {
  const repo = makeRepoCopy(t, "tr-repo-", { linkPackageDeps: withScaffoldedTool });
  const trialDir = makeExtDir(t, "tr-dir-");
  const binDir = makeExtDir(t, "tr-bin-");
  const id = "tag-note";
  const model = "example/tagger";
  const revision = "c".repeat(40);

  const put = (name, data) => {
    const p = join(trialDir, name);
    writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    return p;
  };
  const digest = (p) => sha(readFileSync(p));

  const intake = put("intake.json", {
    model, revision,
    source: `https://huggingface.co/api/models/${model}/revision/${revision}?blobs=true`,
    card: `https://huggingface.co/${model}/tree/${revision}`,
    outcome: "Tag notes into JSON",
    license: "mit", terms: {}, notices: [],
    graphs: [{ file: "model.onnx", bytes: 4096, tensors: [], graphBytes: 4096 }],
    external: [], support: [], blocked: [], review: [], status: "candidate",
  });
  const terms = put("LICENSE.txt", "MIT license fixture text");
  const license = put("license.json", {
    model, revision, card: `https://huggingface.co/${model}/tree/${revision}`,
    file: terms, licenseSha256: digest(terms),
    terms: "MIT license verified on pinned revision",
    dependencies: "No restricted upstream tokenizer or weights",
    trainingData: "Synthetic public dataset cleared for testing",
    flags: [], resolutions: [],
  });
  const weights = put("model.onnx", "W".repeat(4096));
  const c0In = put("case0-in.txt", "apple");
  const c0Exp = put("case0-exp.json", '{"tag":"fruit"}\n');
  const c1In = put("case1-in.txt", "chair");
  const c1Exp = put("case1-exp.json", '{"tag":"object"}\n');
  const c1Out = put("case1-cpu-out.json", '{"tag":"object"}\n');
  const modelOff = put("case1-off.json", '{"tag":"none"}\n');
  const quality = put("quality.md", "Independent quality notes for both synthetic cases.");

  put("rights.json", {
    model, revision, rights: "pass", licenseEvidence: license,
    brief: {
      original: "Tag plain-text notes and save deterministic JSON labels.",
      requirements: [
        { instruction: "Save JSON labels for each note", check: "Exported JSON matches expected label bytes", mandatory: true },
      ],
    },
    pins: [{ name: "model.onnx", file: weights, sha256: digest(weights) }],
    cases: [{ input: c0In, expected: c0Exp }, { input: c1In, expected: c1Exp }],
  });
  const cpu = put("cpu.json", {
    model, revision, id, backend: "cpu", elapsedMs: 5,
    input: c1In, expected: c1Exp,
    inputSha256: digest(c1In), outputSha256: digest(c1Out),
    licenseSha256: digest(license), modelFile: weights, modelSha256: digest(weights),
  });
  const checks = put("checks.json", {
    model, revision, id, rights: "pass", cpu: "pass",
    licenseEvidence: license, cpuEvidence: cpu, outputEvidence: c1Out,
    modelOff, qualityEvidence: quality, gaps: "synthetic regression fixture",
  });

  if (withScaffoldedTool) {
    const scaffold = join(repo, ".agents/skills/new-tool/scripts/scaffold.mjs");
    const applied = runNode(scaffold, [
      intake, id, "Tag Note", "Tag a note and save JSON labels.", "text", "txt", "json", "--apply", "--evidence", checks,
    ], { cwd: repo });
    assert.equal(applied.status, 0, applied.out);
    const adapterPath = join(repo, `packages/tooldrawer/src/tools/${id}.mjs`);
    writeFileSync(
      adapterPath,
      readFileSync(adapterPath, "utf8").replace(
        'async function infer() {\n  throw new ToolError("Model adapter pending.");',
        'async function infer(path) {\n  const fs = await import("node:fs");\n  if (process.env.TD_FAIL_ADAPTER === "1") throw new ToolError("Simulated mid-proof failure");\n  const txt = fs.readFileSync(path, "utf8");\n  return Buffer.from(txt.includes("apple") ? "{\\"tag\\":\\"fruit\\"}\\n" : "{\\"tag\\":\\"object\\"}\\n");',
      ),
    );
    const panelPath = join(repo, `src/tools/${id}.js`);
    writeFileSync(panelPath, readFileSync(panelPath, "utf8").replace(/Model adapter pending/g, "Simulated panel adapter"));
  }

  const logFile = join(trialDir, "invocations.log");
  const commitFile = join(trialDir, "fake-head.txt");
  writeFileSync(commitFile, "1111111111111111111111111111111111111111\n");

  const gitShim = join(binDir, "git");
  writeFileSync(gitShim, `#!/bin/sh
if [ "$1" = "--no-optional-locks" ]; then shift; fi
case "$1" in
  status) exit 0 ;;
  grep) exit 1 ;;
  rev-parse) cat "${commitFile}"; exit 0 ;;
  *) exit 0 ;;
esac
`);
  chmodSync(gitShim, 0o755);

  const npmShim = join(binDir, "npm");
  writeFileSync(npmShim, `#!/bin/sh
echo "npm $*" >> "${logFile}"
if [ -n "$TD_TRIAL_EXPORT" ] && [ -n "$TD_TRIAL_EXPECTED" ]; then
  if [ "$TD_PARTIAL_WEB" = "1" ]; then
    printf '{"tag":' > "$TD_TRIAL_EXPORT"
    exit 130
  fi
  cp "$TD_TRIAL_EXPECTED" "$TD_TRIAL_EXPORT"
fi
exit 0
`);
  chmodSync(npmShim, 0o755);

  const env = (extra = {}) => auditEnv(join(trialDir, "cache"), {
    PATH: `${binDir}:${process.env.PATH}`, QA_PORT: "8991", ...extra,
  });
  return { repo, trialDir, id, intake, logFile, commitFile, c0In, c0Exp, env };
}

test("trial.mjs pack is idempotent without repeating pack-check, and recovers partial JSON receipts", (t) => {
  const { repo, trialDir, env } = setupTrialFixture(t, { withScaffoldedTool: true });
  const trialScript = join(repo, ".agents/skills/new-tool/scripts/trial.mjs");
  const packCheck = join(repo, ".agents/skills/new-tool/scripts/pack-check.mjs");
  const packLog = join(trialDir, "pack-check.log");

  writeFileSync(
    packCheck,
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(packLog)}, "pack-check\\n");\n` +
      readFileSync(packCheck, "utf8"),
  );

  // 1) Partial/truncated baseline.json recovers cleanly on pack (and prove refuses without raw SyntaxError).
  writeFileSync(join(trialDir, "baseline.json"), '{"clearance":[');
  const proveBadBase = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.notEqual(proveBadBase.status, 0);
  assert.doesNotMatch(proveBadBase.stderr, /SyntaxError/);

  const first = runNode(trialScript, ["pack", trialDir], { cwd: repo, env: env() });
  assert.equal(first.status, 0, first.out);
  assert.equal(readFileSync(packLog, "utf8").trim().split("\n").length, 1);

  // 2) Rerun pack reuses valid baseline without re-running pack-check.
  const second = runNode(trialScript, ["pack", trialDir], { cwd: repo, env: env() });
  assert.equal(second.status, 0, second.out);
  assert.equal(readFileSync(packLog, "utf8").trim().split("\n").length, 1, "pack-check must not run twice");

  // 3) Partial/0-byte case-0.json recovers cleanly on prove.
  writeFileSync(join(trialDir, "case-0.json"), "");
  const proved = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.equal(proved.status, 0, proved.out);
  assert.ok(JSON.parse(readFileSync(join(trialDir, "case-0.json"), "utf8")).web);

  // 4) Partial intake.json recovers cleanly on start, while valid intake.json still refuses with EEXIST.
  const startDir = makeExtDir(t, "tr-start-");
  const fixtureMeta = join(startDir, "meta.json");
  writeFileSync(fixtureMeta, JSON.stringify({ id: "example/tagger", sha: "c".repeat(40), private: false, gated: false }));
  writeFileSync(join(startDir, "intake.json"), "");
  const startRec = runNode(trialScript, ["start", startDir, "https://huggingface.co/example/tagger", "Tag notes", "--fixture", fixtureMeta], { cwd: repo, env: env() });
  assert.equal(startRec.status, 0, startRec.out);
  const startDup = runNode(trialScript, ["start", startDir, "https://huggingface.co/example/tagger", "Tag notes", "--fixture", fixtureMeta], { cwd: repo, env: env() });
  assert.notEqual(startDup.status, 0);
  assert.match(startDup.stderr, /EEXIST/);
});

test("trial.mjs resumes per surface without duplicating QA or orphaning run-* dirs, and guards stale commits", (t) => {
  const { repo, trialDir, id, intake, logFile, commitFile, env } = setupTrialFixture(t, { withScaffoldedTool: true });
  const trialScript = join(repo, ".agents/skills/new-tool/scripts/trial.mjs");
  const reviewScript = join(repo, ".agents/skills/new-tool/scripts/review.mjs");

  assert.equal(runNode(trialScript, ["pack", trialDir], { cwd: repo, env: env() }).status, 0);

  // Attempt 0: interrupted QA leaves partial web.json -> rerun cleans it up and proceeds cleanly.
  const failWeb = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env({ TD_PARTIAL_WEB: "1" }) });
  assert.notEqual(failWeb.status, 0);
  assert.equal(readdirSync(trialDir).filter((n) => n.startsWith("run-")).length, 1);

  // Attempt 1: web QA passes on case 0, local adapter fails.
  const fail0 = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env({ TD_FAIL_ADAPTER: "1" }) });
  assert.notEqual(fail0.status, 0);
  assert.equal(readdirSync(trialDir).filter((n) => n.startsWith("run-")).length, 1);

  // Attempt 2: resumes case 0 reusing verified web export (3 total QA calls: 1 failed partial + 2 real cases, 2 run-* dirs total).
  const okBoth = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.equal(okBoth.status, 0, okBoth.out);
  assert.equal(readFileSync(logFile, "utf8").trim().split("\n").length, 3, "QA must run once per case after partial recovery");
  assert.equal(readdirSync(trialDir).filter((n) => n.startsWith("run-")).length, 2, "No orphaned run-* directories");

  // Attempt 3: partial/corrupt verified.json recovers cleanly on prove without re-running QA.
  writeFileSync(join(trialDir, "verified.json"), "{");
  const recVer = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.equal(recVer.status, 0, recVer.out);
  assert.equal(readFileSync(logFile, "utf8").trim().split("\n").length, 3);
  assert.ok(JSON.parse(readFileSync(join(trialDir, "verified.json"), "utf8")).stamp);

  // Partial shrink.json does not crash review.mjs with SyntaxError.
  writeFileSync(join(trialDir, "shrink.json"), '{"verdict":"pass",');
  const rev = runNode(reviewScript, [intake, id], { cwd: repo, env: env() });
  assert.equal(rev.status, 0, rev.out);
  assert.match(rev.stdout, /Shrink — incomplete \(corrupt or truncated/);

  // Stale commit guard still blocks after HEAD advances.
  writeFileSync(commitFile, "2222222222222222222222222222222222222222\n");
  const stale = runNode(trialScript, ["review", trialDir], { cwd: repo, env: env() });
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /Stale proof/);

  // Prove runs both cases again for the new commit and keeps the earlier run folders.
  const again = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.equal(again.status, 0, again.out);
  assert.match(again.stderr, /case-0\.json is from an earlier commit/);
  assert.equal(readFileSync(logFile, "utf8").trim().split("\n").length, 5, "QA must run once more per case");
  assert.equal(readdirSync(trialDir).filter((n) => n.startsWith("run-")).length, 4);
  const verifiedPath = join(trialDir, "verified.json");
  const verified = readFileSync(verifiedPath, "utf8");
  assert.equal(JSON.parse(verified).stamp.commit, "2".repeat(40));

  // A failed rebuild leaves no combined receipt behind from the older commit.
  writeFileSync(commitFile, "3333333333333333333333333333333333333333\n");
  assert.notEqual(runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env({ TD_FAIL_ADAPTER: "1" }) }).status, 0);
  assert.equal(existsSync(verifiedPath), false);
  assert.equal(runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() }).status, 0);

  // Current-stamp receipts that disagree with the files are tampering, never a rebuild.
  const calls = readFileSync(logFile, "utf8");
  const forged = JSON.parse(readFileSync(verifiedPath, "utf8"));
  const good = readFileSync(verifiedPath, "utf8");
  forged.evidence[0].files[2].sha256 = "0".repeat(64);
  writeFileSync(verifiedPath, JSON.stringify(forged));
  const tampered = runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() });
  assert.notEqual(tampered.status, 0);
  assert.match(tampered.stderr, /Stale proof/);
  writeFileSync(verifiedPath, good);
  const { web } = JSON.parse(readFileSync(join(trialDir, "case-1.json"), "utf8"));
  writeFileSync(web, '{"tag":"edited"}\n');
  assert.notEqual(runNode(trialScript, ["prove", trialDir], { cwd: repo, env: env() }).status, 0);
  assert.equal(readFileSync(logFile, "utf8"), calls, "tampering must not trigger new QA");
});

test("prove-local.mjs resumes CLI and stdio on batch failure without orphans and allows sibling external dirs", (t) => {
  const { repo, id, c0In, c0Exp, env } = setupTrialFixture(t, { withScaffoldedTool: true });
  const proveLocal = join(repo, ".agents/skills/new-tool/scripts/prove-local.mjs");
  const outDir = makeExtDir(t, "pl-out-");
  const callLog = join(outDir, "adapter-calls.log");

  const adapterPath = join(repo, `packages/tooldrawer/src/tools/${id}.mjs`);
  writeFileSync(
    adapterPath,
    readFileSync(adapterPath, "utf8").replace(
      'const txt = fs.readFileSync(path, "utf8");',
      `fs.appendFileSync(${JSON.stringify(callLog)}, "call\\n");
  const n = fs.readFileSync(${JSON.stringify(callLog)}, "utf8").trim().split("\\n").length;
  if (n === 3) throw new ToolError("Simulated batch interruption after CLI+stdio passed");
  const txt = fs.readFileSync(path, "utf8");`,
    ),
  );

  // Run 1: CLI (#1) ok, stdio (#2) ok, batch (#3) fails.
  const r1 = runNode(proveLocal, [id, c0In, c0Exp, outDir], { cwd: repo, env: env() });
  assert.notEqual(r1.status, 0);
  assert.equal(readdirSync(outDir).filter((n) => n.startsWith("proof-")).length, 1);

  // Run 2: reuses verified CLI and stdio checkpoints, runs only batch (#4), leaves 1 proof-* dir total.
  const r2 = runNode(proveLocal, [id, c0In, c0Exp, outDir], { cwd: repo, env: env() });
  assert.equal(r2.status, 0, r2.out);
  assert.equal(readFileSync(callLog, "utf8").trim().split("\n").length, 4, "CLI and stdio must not re-run");
  assert.equal(readdirSync(outDir).filter((n) => n.startsWith("proof-")).length, 1, "Zero orphaned proof-* dirs");

  // Sibling directory sharing cwd prefix (`<repo>-evidence`) is accepted; inside-checkout dir is rejected.
  const sibling = repo + "-evidence";
  mkdirSync(sibling, { recursive: true });
  t.after(() => rmSync(sibling, { recursive: true, force: true }));
  const sibOk = runNode(proveLocal, [id, c0In, c0Exp, sibling], { cwd: repo, env: env() });
  assert.equal(sibOk.status, 0, sibOk.out);

  const insideBad = runNode(proveLocal, [id, c0In, c0Exp, join(repo, "sub")], { cwd: repo, env: env() });
  assert.notEqual(insideBad.status, 0);
});

test("scaffolded tool batch resume preserves user edits, skips completed items, and recovers 0-byte locks", (t) => {
  const root = makeRepoCopy(t, "batch-sc-", { linkPackageDeps: true });
  const ext = makeExtDir(t, "batch-ext-");
  const id = "tag-note";
  const bin = join(root, "packages/tooldrawer/bin/tooldrawer.mjs");
  const cacheDir = join(ext, "cache");
  const { intake, checks } = writeQualificationEvidence(ext, id, "example/batch-tagger", "d".repeat(40));

  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const scRes = runNode(scaffold, [
    intake, id, "Tag Note", "Tag a note and save TXT.", "text", "txt", "txt", "--apply", "--evidence", checks,
  ], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(scRes.status, 0, scRes.out);

  const callLog = join(ext, "batch-calls.log");
  const adapterPath = join(root, `packages/tooldrawer/src/tools/${id}.mjs`);
  writeFileSync(
    adapterPath,
    readFileSync(adapterPath, "utf8").replace(
      'async function infer() {\n  throw new ToolError("Model adapter pending.");',
      `async function infer(path) {
  const fs = await import("node:fs");
  fs.appendFileSync(${JSON.stringify(callLog)}, path + "\\n");
  if (path.endsWith("/03.txt") && process.env.TD_KILL_ON_3 === "1") process.kill(process.pid, "SIGINT");
  const txt = fs.readFileSync(path, "utf8");
  if (!txt.trim()) throw inputError("Empty note.");
  return Buffer.from("TAGGED:" + txt);`,
    ),
  );

  const inDir = join(ext, "inputs");
  const outDir = join(ext, "out");
  mkdirSync(inDir, { recursive: true });
  for (let i = 1; i <= 5; i++) writeFileSync(join(inDir, `0${i}.txt`), i === 5 ? "" : `note-${i}`);

  const b1 = runNode(bin, ["batch", inDir, "--steps", id, "-o", outDir, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir, { TD_KILL_ON_3: "1" }),
  });
  assert.notEqual(b1.status, 0);
  const m1 = JSON.parse(readFileSync(join(outDir, "tooldrawer-batch.json"), "utf8"));
  assert.equal(m1.summary.succeeded, 2);

  // User edits output of 02.txt + simulated 0-byte lock left behind:
  // resume must recover the 0-byte lock, preserve user-edited 02.txt, and skip 01.txt.
  const out2 = m1.items.find((it) => it.inputPath.endsWith("/02.txt")).outputs[0].path;
  writeFileSync(out2, "USER-CUSTOM-EDIT-DO-NOT-CLOBBER");
  writeFileSync(join(outDir, ".tooldrawer-batch.lock"), "");

  const b2 = runNode(bin, ["batch", inDir, "--steps", id, "-o", outDir, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir),
  });
  assert.notEqual(b2.status, 0);
  assert.equal(readFileSync(out2, "utf8"), "USER-CUSTOM-EDIT-DO-NOT-CLOBBER");
  const m2 = JSON.parse(readFileSync(join(outDir, "tooldrawer-batch.json"), "utf8"));
  assert.equal(m2.summary.succeeded, 3);
  assert.equal(m2.summary.failed, 2);
  const calls = readFileSync(callLog, "utf8").trim().split("\n");
  assert.equal(calls.filter((c) => c.endsWith("/01.txt")).length, 1);

  // Truncated manifest refuses cleanly without clobbering existing files.
  const outBad = join(ext, "out-bad-manifest");
  mkdirSync(outBad, { recursive: true });
  writeFileSync(join(outBad, "tooldrawer-batch.json"), '{"kind":"tooldrawer-batch"');
  writeFileSync(join(outBad, "01.txt"), "KEEP-ME");
  const bBad = runNode(bin, ["batch", inDir, "--steps", id, "-o", outBad, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir),
  });
  assert.notEqual(bBad.status, 0);
  assert.equal(readFileSync(join(outBad, "01.txt"), "utf8"), "KEEP-ME");
});

test("scaffold.mjs supports multi-extension, wildcard any/*, safe batching, model.file keys, worker URL and mcp-quality", (t) => {
  const root = makeRepoCopy(t, "sc-gaps-", { linkPackageDeps: true });
  const ext = makeExtDir(t, "sc-gaps-ev-");
  const cacheDir = join(ext, "cache");
  const scaffold = join(root, ".agents/skills/new-tool/scripts/scaffold.mjs");
  const bin = join(root, "packages/tooldrawer/bin/tooldrawer.mjs");
  // Copy mcp-quality test + rubric + edit-video-runtime so we can verify real stdio quality & --origins!
  for (const rel of [
    "scripts/edit-video-runtime.mjs",
    "scripts/tool-grade/rubric.mjs",
    "src/tools/model-storage.js",
    "packages/tooldrawer/test/mcp-quality.test.mjs",
  ]) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO, rel), dest);
  }

  // 1) Scaffold wildcard `any` + `*` tool with --origins (checking model.file keys + worker URL + concise MCP).
  const idAny = "inspect-bytes";
  const evAny = writeQualificationEvidence(ext, idAny, "example/byte-inspector", "e".repeat(40));
  const pinsPath = join(ext, "pins.json");
  const addModel = runNode(join(root, "scripts/add-model.mjs"), [
    "example/byte-inspector", "--revision", "e".repeat(40), "--files", "model.onnx",
    "--from", ext, "--manifest", pinsPath, "--out", join(ext, "packed"),
  ], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(addModel.status, 0, addModel.out);

  const publicFiles = ["src/guides.js", "src/tools/drawers.js", "src/tools/model-storage.js", "src/ui/model-note.js"];
  const beforeScaffold = publicFiles.map((rel) => readFileSync(join(root, rel), "utf8"));
  const anyIntake = JSON.parse(readFileSync(evAny.intake, "utf8"));
  writeFileSync(evAny.intake, JSON.stringify({ ...anyIntake, license: ["BSD-2-Clause"] }));
  const scAny = runNode(scaffold, [
    evAny.intake, idAny, "Inspect Bytes", "Inspect an unknown local file and save JSON metadata.",
    "any", "*", "json", "--origins", pinsPath, "--apply", "--evidence", evAny.checks,
  ], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(scAny.status, 0, scAny.out);
  // The card's license and measured size reach the public files with nothing left to fill in.
  assert.match(readFileSync(join(root, "src/guides.js"), "utf8"), /const LICENSES = \{\n  "inspect-bytes": "BSD-2-Clause",/);
  assert.match(readFileSync(join(root, "src/tools/drawers.js"), "utf8"), /DOWNLOAD_SIZE = Object\.freeze\(\{\n  "inspect-bytes": "1 MB",/);

  // Worker URL template uses import.meta.url, never self.location.href in code.
  const workerSrc = readFileSync(join(root, `src/tools/${idAny}/worker.js`), "utf8");
  const workerCode = workerSrc.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.match(workerCode, /new URL\("\.\/", import\.meta\.url\)\.href/);
  assert.doesNotMatch(workerCode, /self\.location\.href/);

  // Generated adapter keys loadAssets by model.file (with collision fallback) and has NO extension gate.
  const anyAdapterPath = join(root, `packages/tooldrawer/src/tools/${idAny}.mjs`);
  const anyAdapter = readFileSync(anyAdapterPath, "utf8");
  assert.match(anyAdapter, /counts\.get\(model\.file\) === 1 \? model\.file : model\.name/);
  assert.doesNotMatch(anyAdapter, /extname\(/);
  assert.match(readFileSync(join(root, "src/tools/drawers.js"), "utf8"), /accept: "\*\/\*"/);
  assert.match(readFileSync(join(root, "packages/tooldrawer/src/core/composition.mjs"), "utf8"), /accepts: \["\*"\]/);

  // 2) Scaffold multi-extension image tool alongside it; verify LOCAL_INSTRUCTIONS stays concise (< 1 KB) and mcp-quality passes!
  const idImg = "level-scan";
  const evImg = writeQualificationEvidence(ext, idImg, "example/scan-leveler", "f".repeat(40));
  // A license without a public guide label is left for a person, and the scaffold says so.
  writeFileSync(evImg.intake, JSON.stringify({ ...JSON.parse(readFileSync(evImg.intake, "utf8")), license: "isc" }));
  const scImg = runNode(scaffold, [
    evImg.intake, idImg, "Level Scan", "Rotate a sideways scan upright and save a PNG copy.",
    "image", "png,jpg,jpeg,webp", "png", "--apply", "--evidence", evImg.checks,
  ], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(scImg.status, 0, scImg.out);
  assert.match(scImg.stdout, /License: add "level-scan" to LICENSES/);
  assert.doesNotMatch(readFileSync(join(root, "src/guides.js"), "utf8").split("\n};")[0], /"level-scan":/);
  const imgAdapter = readFileSync(join(root, `packages/tooldrawer/src/tools/${idImg}.mjs`), "utf8");
  assert.match(imgAdapter, /ALLOWED_EXTS = new Set\(\["\.png","\.jpg","\.jpeg","\.webp"\]\)/);

  // Real stdio MCP quality test (LOCAL_INSTRUCTIONS < 1 KB, TDQS >= 4.5, schemas, annotations, empty {} guidance) passes!
  const mcpQual = runNode("--test", ["packages/tooldrawer/test/mcp-quality.test.mjs"], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(mcpQual.status, 0, mcpQual.out);

  // 3) Wire a synthetic adapter for wildcard tool and test safe batching of extensionless, multi-dot, and hidden files.
  writeFileSync(
    anyAdapterPath,
    anyAdapter.replace(
      'async function infer() {\n  throw new ToolError("Model adapter pending.");',
      'async function infer(path) {\n  const fs = await import("node:fs");\n  return Buffer.from(JSON.stringify({ size: fs.statSync(path).size }) + "\\n");',
    ),
  );
  const wildIn = join(ext, "wild-in");
  const wildOut = join(ext, "wild-out");
  mkdirSync(join(wildIn, "nested"), { recursive: true });
  writeFileSync(join(wildIn, "recovered_001"), "BEGIN:VCALENDAR\nEND:VCALENDAR\n");
  writeFileSync(join(wildIn, "archive.tar.weird"), "payload");
  writeFileSync(join(wildIn, ".DS_Store"), "skip-dotfile");
  writeFileSync(join(wildIn, "nested/skip.txt"), "skip-subdir");

  // Output folder === input folder must still be refused for wildcard tools!
  const sameDir = runNode(bin, ["batch", wildIn, "--steps", idAny, "-o", wildIn, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir),
  });
  assert.notEqual(sameDir.status, 0);
  assert.match(sameDir.out, /also an input folder/);

  // Batch processes extensionless + multi-dot files, omits dotfile and nested folder safely.
  const wildBatch = runNode(bin, ["batch", wildIn, "--steps", idAny, "-o", wildOut, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir),
  });
  assert.equal(wildBatch.status, 0, wildBatch.out);
  const wildRes = JSON.parse(wildBatch.stdout);
  assert.equal(wildRes.succeeded, 2);
  assert.equal(wildRes.omitted.folders, 1);

  // Explicit dotfile input gets a safe non-hidden output filename in outputDir.
  const dotOut = join(ext, "dot-out");
  const dotBatch = runNode(bin, ["batch", join(wildIn, ".DS_Store"), "--steps", idAny, "-o", dotOut, "--offline", "--json"], {
    cwd: root, env: auditEnv(cacheDir),
  });
  assert.equal(dotBatch.status, 0, dotBatch.out);
  const dotManifest = JSON.parse(readFileSync(join(dotOut, "tooldrawer-batch.json"), "utf8"));
  const savedName = dotManifest.items[0].outputs[0].path.split("/").pop();
  assert.ok(!savedName.startsWith("."), "Output filename must not be hidden: " + savedName);

  // 4) Clean --remove of both tools (multi-ext and wildcard --origins) works cleanly.
  // A license added by hand, as the scaffold asked, goes too.
  const guidesPath = join(root, "src/guides.js");
  writeFileSync(guidesPath, readFileSync(guidesPath, "utf8").replace("const LICENSES = {\n", 'const LICENSES = {\n  "level-scan": "CC-BY-4.0",\n'));
  const rmImg = runNode(scaffold, ["--remove", idImg], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(rmImg.status, 0, rmImg.out);
  writeFileSync(anyAdapterPath, anyAdapter);
  const rmAny = runNode(scaffold, ["--remove", idAny], { cwd: root, env: auditEnv(cacheDir) });
  assert.equal(rmAny.status, 0, rmAny.out);
  assert.deepEqual(publicFiles.map((rel) => readFileSync(join(root, rel), "utf8")), beforeScaffold);
});
