import { assertNoRightsHold } from "./rights-hold.mjs";
import { isMain } from "../../../../scripts/args.mjs";
import { validateBrief, assess } from "./requirements.mjs";
import { isTextScorer } from "./text-score.mjs";
import { verifyLocal } from "./local-evidence.mjs";
import { workflowReview } from "./workflow.mjs";
import { stripJsComments, verifyModelProof } from "./model-proof.mjs";
import { founder } from "./founder.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { clearRights, qualify, fingerprint, exportExtension, scoreEvidence, clearDerived, frozenFiles, contentKey, weightDigest } from "./evidence.mjs";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const helper = name => fileURLToPath(new URL(name + ".mjs", import.meta.url));
const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8" }).trim();
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function readJsonState(filePath) {
  if (!existsSync(filePath)) return { state: "missing" };
  try {
    const value = JSON.parse(readFileSync(filePath, "utf8"));
    if (value && typeof value === "object") return { state: "valid", value };
    return { state: "corrupt", error: new Error("Expected JSON object in " + filePath) };
  } catch (error) {
    return { state: "corrupt", error };
  }
}

function atomicWriteJson(filePath, value) {
  const target = resolve(filePath);
  const dir = dirname(target);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(target)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  let renamed = false;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, target);
    renamed = true;
  } finally {
    if (!renamed) rmSync(tmp, { force: true });
  }
}

// A receipt from an earlier commit or evidence set is stale, not corrupt. Prove runs
// it again. A receipt that claims the current stamp but disagrees with the files on
// disk still fails, because rebuilding would hide tampering.
function isStale(record, stamp) {
  return ["commit", "baseline", "basis"].some(key => !isDeepStrictEqual(record?.[key], stamp[key]));
}

function validateBaseline(baseline, clearance, pins) {
  assert.deepEqual(clearance, baseline.clearance, "Rights or intake changed");
  assert(Array.isArray(baseline.packing) && baseline.packing.length === pins.length, "Baseline packing mismatch");
  for (const [i, p] of baseline.packing.entries()) {
    assert.equal(weightDigest(pins[i].file), pins[i].sha256, "Stale pin");
    assert(p.codec === "gzip" && p.sha256 === pins[i].sha256 && p.bytes > 0 && p.bytes === p.decoded && p.packed > 0, "Invalid baseline packing record");
  }
}

// Before the first proof only code that runs has to be finished. The artwork, the search
// phrases and the sign-in questions are checked by review.mjs before anything goes live.
const RUNS = id => ["src/tools/" + id + ".js", "src/tools/" + id, "packages/tooldrawer/src", "tests/qa/" + id + ".spec.mjs"];

function candidate(id, action) {
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Commit the prototype before proof");
  const scan = spawnSync("git", ["grep", "-lF", "TODO(new-tool " + id + ")", "--",
    ...(action === "prove" ? RUNS(id) : ["src", "packages", "tests", "scripts", "public", "art"])]);
  assert.equal(scan.status, 1, "Resolve scaffold markers or scan failure");
  const workerPath = "src/tools/" + id + "/worker.js";
  const targets = [
    "src/tools/" + id + ".js",
    "packages/tooldrawer/src/tools/" + id + ".mjs",
    ...(existsSync(workerPath) ? [workerPath] : []),
  ];
  for (const path of targets) {
    const src = stripJsComments(readFileSync(path, "utf8"));
    assert.doesNotMatch(src, /Model adapter pending/);
    assert.doesNotMatch(src, /Placeholder result for/);
  }
  return git("rev-parse", "HEAD");
}

// Reopen the files on every review. A successful command alone proves nothing.
export function inspect(id, cases) {
  assert.equal(cases.length, 2);
  const seen = new Set();
  const sources = new Set(cases.flatMap(c => [c.input, ...(c.companion ? [c.companion] : [])])
    .map(path => contentKey(fingerprint(path))));
  const records = cases.map(c => {
    const { input, expected, web, local } = c;
    const receipt = read(local);
    assert.equal(receipt.id, id);
    const files = [input, expected, web, receipt.cli, receipt.stdio, receipt.batch].map(fingerprint);
    const scoredText = isTextScorer(c.scorer);
    for (const { key } of scoredText ? [...files, fingerprint(c.modelOff)] : files) {
      assert(!seen.has(key), "Reused file");
      seen.add(key);
    }
    const [source, reference, ...outputs] = files;
    assert.notEqual(source.sha256, reference.sha256, "Pass-through");
    if (scoredText) {
      for (const output of outputs) {
        assert.equal(extname(output.path), exportExtension(c), "Wrong export extension");
        assert(!sources.has(contentKey(output)), "Copied input or companion");
      }
    }
    if (c.scorer !== undefined) {
      assert.equal(receipt.sha256, outputs[1].sha256);
      assert.equal(receipt.bytes, outputs[1].bytes);
      const score = scoreEvidence(c, receipt.cli, web, receipt.stdio, receipt.batch);
      return { files, receipt: fingerprint(local), score };
    }
    assert(!sources.has(contentKey(reference)), "Copied input or companion");
    assert.equal(receipt.sha256, reference.sha256);
    assert.equal(receipt.bytes, reference.bytes);
    for (const output of outputs) assert.equal(output.sha256, reference.sha256, "Export mismatch");
    return { files, receipt: fingerprint(local) };
  });
  for (const index of [0, 1]) assert.notEqual(contentKey(records[0].files[index]), contentKey(records[1].files[index]), "Need contrasting cases");
  assert.equal(cases[0].scorer, cases[1].scorer);
  if (records[0].score) {
    const [a, b] = records.map(r => r.score);
    assert(a.input !== b.input && a.truth !== b.truth, "Need distinct decoded fixtures");
    assert(!a.scores.some(x => b.scores.some(y => x.digest === y.digest)), "Constant output");
  }
  return records;
}

function reusableWebExport(webCpPath, caseKey, web, c) {
  const cpState = readJsonState(webCpPath);
  if (cpState.state !== "valid") return false;
  const cp = cpState.value;
  if (cp.caseKey !== caseKey || cp.web !== web || !existsSync(web)) return false;
  try {
    const current = fingerprint(web);
    assert.deepEqual(current, cp.download);
    if (c.scorer !== undefined) scoreEvidence(c, web);
    else assert.equal(current.sha256, fingerprint(c.expected).sha256);
    return true;
  } catch {
    return false;
  }
}

// The daily rehearsal and scaffold check the same frozen inputs as prove.
// This part never executes a candidate, starts a download or writes a receipt.
function readTrial(path) {
  const intakeState = readJsonState(path("intake.json"));
  if (intakeState.state !== "valid") {
    throw new Error("intake.json is missing or corrupt. Rerun `trial.mjs start` to rebuild it.");
  }
  const intake = intakeState.value;
  const { model, revision, status, blocked, source, outcome } = intake;
  assert(["candidate", "review"].includes(status) && !blocked.length && outcome?.trim() && /^[a-f0-9]{40}$/.test(revision));
  const prefix = "https://huggingface.co/api/models/";
  assert(typeof source === "string" && source.startsWith(prefix), "Fixture or missing live metadata");
  const [repo, ref] = source.slice(prefix.length).split("?")[0].split("/revision/");
  assert(repo.toLowerCase() === model.toLowerCase() && source === prefix + repo + (ref ? "/revision/" + ref : "") + "?blobs=true");
  assertNoRightsHold(path("intake.json"));
  const rights = read(path("rights.json"));
  const license = clearRights(intake, rights);
  assert(Array.isArray(rights.pins) && rights.pins.length);
  if (intake.graphs?.length) {
    assert(rights.pins.every(p => typeof p.name === "string" && p.name), "Include upstream filenames");
    assert(rights.pins.some(p => intake.graphs.some(g => g.file === (p.derivedFrom ?? p.name))), "Pin the selected graph");
  }
  for (const pin of rights.pins) {
    if (pin.derivedFrom !== undefined) {
      assert(pin.derivedFrom === "weights" || intake.graphs?.some(g => g.file === pin.derivedFrom), "derivedFrom names no upstream file");
      clearDerived(intake, pin, rights.conversion);
      continue;
    }
    const upstream = intake.graphs?.find(g => g.file === pin.name);
    for (const tensor of upstream?.tensors ?? []) {
      const part = rights.pins.find(p => p.name === tensor.file);
      assert(part && (!tensor.sha256 || tensor.sha256 === part.sha256), "Missing or mismatched external tensor");
    }
    if (upstream?.sha256) assert.equal(pin.sha256, upstream.sha256, "Graph differs from pinned metadata");
  }
  const { cases, brief } = rights;
  validateBrief(brief);
  assert(Array.isArray(cases) && cases.length === 2);
  assert.equal(cases[0].scorer, cases[1].scorer);
  if (cases[0].scorer !== undefined) exportExtension(cases[0]);
  const clearance = frozenFiles(path("intake.json"), path("rights.json"), rights, license);
  return { intake, rights, clearance, license };
}

export function qualifiedTrial(directory) {
  const path = name => join(resolve(directory), name);
  return checkTrial(path, readTrial(path));
}

function checkTrial(path, { intake, rights, clearance, license }) {
  const { model, revision } = intake;
  const { cases } = rights;
  const baseState = readJsonState(path("baseline.json"));
  if (baseState.state !== "valid") {
    throw new Error("baseline.json is missing or corrupt. Rerun `trial.mjs pack` to rebuild it.");
  }
  const baseline = baseState.value;
  validateBaseline(baseline, clearance, rights.pins);

  const checks = read(path("checks.json"));
  const { id, licenseEvidence, outputEvidence, modelOff, qualityEvidence } = checks;
  assert(typeof id === "string" && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id));
  assert(checks.model === model && checks.revision === revision && checks.rights === "pass" && checks.cpu === "pass");
  assert(licenseEvidence === rights.licenseEvidence);
  assert.equal(checks.scorer, cases[1].scorer);
  if (checks.scorer !== undefined) assert.equal(modelOff, cases[1].modelOff);
  const run = qualify(intake, checks, id);
  assert(run.input === cases[1].input && run.expected === cases[1].expected && rights.pins.some(p => p.sha256 === run.modelSha256));
  const basis = [...clearance, ...[path("checks.json"), checks.cpuEvidence, qualityEvidence, outputEvidence, modelOff].map(fingerprint)];
  assert.equal(new Set(basis.slice(-3).map(f => f.key)).size, 3, "Separate quality and ablation files");
  return { intake, rights, baseline, run, checks, basis, license };
}

function main([action, directory, ...args]) {
  const root = realpathSync(directory);
  assert(!((root + sep).startsWith(realpathSync(".") + sep)), "Use an external trial directory");
  const path = name => join(root, name);

  if (action === "start") {
    const [url, outcome, ...options] = args;
    const allowed = new Set(["--fixture", "--readme", "--license"]);
    const seen = new Set();
    let validOpts = options.length % 2 === 0;
    for (let i = 0; validOpts && i < options.length; i += 2) {
      const flag = options[i], value = options[i + 1];
      if (!allowed.has(flag) || seen.has(flag) || typeof value !== "string" || !value.trim() || allowed.has(value) || value === "--help") validOpts = false;
      seen.add(flag);
    }
    assert(outcome?.trim() && validOpts);
    const intakeState = readJsonState(path("intake.json"));
    if (intakeState.state === "valid") {
      throw Object.assign(new Error("EEXIST: intake.json already exists: " + path("intake.json")), { code: "EEXIST" });
    }
    const result = spawnSync(process.execPath, [helper("intake"), url, ...options], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    assert([0, 2].includes(result.status), "Intake failed");
    const intake = JSON.parse(result.stdout);
    atomicWriteJson(path("intake.json"), { ...intake, outcome });
    process.exitCode = result.status;
    return;
  }

  assert(!args.length && ["pack", "prove", "review"].includes(action));
  const trial = readTrial(path);
  const { intake, rights, clearance } = trial;
  const { model, revision, outcome } = intake;
  const { cases, brief } = rights;
  if (action === "pack") {
    const baseState = readJsonState(path("baseline.json"));
    if (baseState.state === "valid") {
      validateBaseline(baseState.value, clearance, rights.pins);
      return;
    }
    const packing = rights.pins.map(({ file, sha256: digest }) => JSON.parse(execFileSync(process.execPath, [helper("pack-check"), file, digest])));
    atomicWriteJson(path("baseline.json"), { clearance, packing });
    return;
  }

  const { baseline, run, checks, basis } = checkTrial(path, trial);
  const { id, qualityEvidence, gaps } = checks;
  const stamp = { commit: candidate(id, action), baseline: fingerprint(path("baseline.json")), basis };
  if (action === "prove") {
    // A converted file is on no server yet. The CLI and the browser tests both read this
    // folder, which Git ignores, before they try the network.
    const saved = resolve("dist/qa-models");
    mkdirSync(saved, { recursive: true });
    for (const pin of rights.pins) copyFileSync(pin.file, join(saved, pin.sha256 + ".bin"));
  }
  const results = [];
  for (const [i, c] of cases.entries()) {
    const name = "case-" + i + ".json";
    const caseState = readJsonState(path(name));
    const caseKey = sha256(JSON.stringify({ index: i, stamp }));
    const dir = path("run-" + i + "-" + caseKey.slice(0, 12));
    const web = join(dir, "web" + exportExtension(c));
    const webCpPath = join(dir, "web-checkpoint.json");
    if (action === "prove" && (caseState.state !== "valid" || isStale(caseState.value, stamp))) {
      if (caseState.state === "valid") console.error(`${name} is from an earlier commit or evidence set. Proving it again.`);
      // The combined receipt describes the cases it was built from, so it goes first.
      rmSync(path("verified.json"), { force: true });
      mkdirSync(dir, { recursive: true });
      assert.equal(realpathSync(dir), dir, "Redirected run directory");
      if (!reusableWebExport(webCpPath, caseKey, web, c)) {
        assert(/^[1-9]\d{3,4}$/.test(process.env.QA_PORT ?? ""), "Set a dedicated QA_PORT");
        rmSync(web, { force: true });
        execFileSync("npm", ["run", "qa", "--", "tests/qa/" + id + ".spec.mjs"], {
          stdio: "inherit", env: { ...process.env, QA_MODEL_CACHE: "1", TD_TRIAL_SCORER: c.scorer ?? "", TD_TRIAL_MODEL_OFF: c.modelOff ?? "", TD_TRIAL_COMPANION: c.companion || "", TD_TRIAL_INPUT: resolve(c.input), TD_TRIAL_EXPECTED: resolve(c.expected), TD_TRIAL_EXPORT: web },
        });
        if (c.scorer !== undefined) scoreEvidence(c, web);
        else assert.equal(fingerprint(web).sha256, fingerprint(c.expected).sha256);
        atomicWriteJson(webCpPath, { caseKey, web, download: fingerprint(web) });
      }

      const output = execFileSync(process.execPath, [helper("prove-local"), id, c.input, c.expected, dir,
        ...(c.companion ? [c.option, c.companion] : [])], {
        encoding: "utf8",
        env: { ...process.env, TD_TRIAL_COMMIT: stamp.commit, TD_TRIAL_SCORER: c.scorer ?? "", TD_TRIAL_MODEL_OFF: c.modelOff ?? "" },
      }).trim();
      const local = join(output, "proof.json");
      if (c.scorer !== undefined) {
        const receipt = read(local);
        scoreEvidence(c, receipt.cli, web, receipt.stdio, receipt.batch);
      }
      assert.equal(candidate(id, action), stamp.commit);
      atomicWriteJson(path(name), { ...stamp, web, local, download: fingerprint(web), proof: fingerprint(local) });
    }
    const finalCase = readJsonState(path(name));
    if (finalCase.state !== "valid") {
      throw new Error(`${name} is missing or corrupt. Rerun \`trial.mjs prove\` to rebuild it.`);
    }
    const { web: savedWeb, local, download, proof, ...record } = finalCase.value;
    assert.deepEqual(record, stamp, "Stale proof");
    assert.equal(savedWeb, web, "Wrong web export");
    assert.equal(download.path, web, "Redirected web export");
    assert.deepEqual(read(webCpPath), { caseKey, web, download }, "Stale web checkpoint");
    assert.deepEqual(download, fingerprint(web));
    assert.equal(local, join(dir, basename(dirname(local)), "proof.json"), "Wrong local proof");
    assert.equal(proof.path, local, "Redirected local proof");
    assert.deepEqual(proof, fingerprint(local));
    verifyLocal(dirname(local), id, c, stamp.commit, read(local));
    results.push({ ...c, web, local });
  }
  for (const item of basis) assert.deepEqual(item, fingerprint(item.path));
  const evidence = inspect(id, results);
  const verState = readJsonState(path("verified.json"));
  if (action === "prove" && (verState.state !== "valid" || isStale(verState.value.stamp, stamp))) {
    atomicWriteJson(path("verified.json"), { stamp, evidence });
  }
  const finalVer = readJsonState(path("verified.json"));
  if (finalVer.state !== "valid") {
    throw new Error("verified.json is missing or corrupt. Rerun `trial.mjs prove` to rebuild it.");
  }
  assert.deepEqual(finalVer.value, { stamp, evidence }, "Stale proof");
  if (isTextScorer(checks.scorer)) {
    for (const [i, { score }] of evidence.entries()) {
      const { digest, ...metrics } = score.scores[0];
      console.log("Case " + (i + 1), JSON.stringify({ scorer: score.mode, metrics, modelOff: score.controls[0], exportSha256: digest }));
    }
  }
  if (action === "review") {
    const findings = existsSync(path("findings.json")) ? read(path("findings.json")) : [];
    const flow = existsSync(path("workflow.json")) ? read(path("workflow.json")) : null;
    const report = assess(brief, findings, evidence, { flow });
    const { output, localAudit } = workflowReview(flow, evidence, id, stamp.commit);
    const staticChecks = verifyModelProof({ id, cwd: process.cwd(), intake, rights, checks, run });
    Object.assign(report, { output, localAudit, staticChecks });
    report.complete &&= output.pass && localAudit.pass && staticChecks.pass;
    console.log(brief.original, JSON.stringify(report, null, 2));
    if (!report.complete) {
      console.error("Incomplete review. Report missed requirements, output, audit and static screening gaps separately.");
      process.exitCode = 2;
      return;
    }
  } else console.log("File proof only. Inspect saved outputs and verify requirements before handoff.");
  console.log([
    "# " + outcome, "Local export comparison only — " + id + " @ " + stamp.commit,
    model + " @ " + revision, "Local route to verify — /" + id + "?td_probe=audit", founder(id),
    "Input → reference → downloaded file → local receipts",
    ...results.map(c => [c.input, c.expected, c.web, c.local].join(" → ")),
    "Quality notes — " + qualityEvidence,
    "Local gzip only, original → packed bytes — " + baseline.packing.map(p => p.bytes + " → " + p.packed).join(", "),
    "Unverified here — rights judgment, real model execution (static screening cannot prove inference), semantic quality, delivery fallback, hosts, phone, batch resume, composition, telemetry and release QA.",
    "Other gaps — " + (gaps || "unspecified"), "No publication or release authorization.",
  ].join("\n\n"));
}
if (isMain(import.meta)) main(process.argv.slice(2));
