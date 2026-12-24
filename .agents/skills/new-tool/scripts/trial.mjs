import { isMain } from "../../../../scripts/args.mjs";
import { validateBrief, assess } from "./requirements.mjs";
import { founder } from "./founder.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { clearRights, qualify, fingerprint, imageScore } from "./evidence.mjs";
import { readFileSync, writeFileSync, realpathSync, mkdtempSync, existsSync } from "node:fs";
import { join, resolve, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const helper = name => fileURLToPath(new URL(name + ".mjs", import.meta.url));
const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8" }).trim();
function candidate(id) {
  assert.equal(git("status", "--porcelain", "--untracked-files=all"), "", "Commit the prototype before proof");
  const scan = spawnSync("git", ["grep", "-lF", "TODO(new-tool " + id + ")", "--", "src", "packages", "tests", "scripts", "public", "art"]);
  assert.equal(scan.status, 1, "Resolve scaffold markers or scan failure");
  for (const path of ["src/tools/" + id + ".js", "packages/tooldrawer/src/tools/" + id + ".mjs"])
    assert.doesNotMatch(readFileSync(path, "utf8"), /Model adapter pending/);
  return git("rev-parse", "HEAD");
}

// Reopen the files on every review. A successful command alone proves nothing.
export function inspect(id, cases) {
  assert.equal(cases.length, 2);
  const seen = new Set();
  const records = cases.map(c => {
    const { input, expected, web, local } = c;
    const receipt = read(local);
    assert.equal(receipt.id, id);
    const files = [input, expected, web, receipt.cli, receipt.stdio, receipt.batch].map(fingerprint);
    for (const { key } of files) {
      assert(!seen.has(key), "Reused file");
      seen.add(key);
    }
    const [source, reference, ...outputs] = files;
    assert.notEqual(source.sha256, reference.sha256, "Pass-through");
    if (c.scorer !== undefined) {
      assert.equal(receipt.sha256, outputs[1].sha256);
      assert.equal(receipt.bytes, outputs[1].bytes);
      const score = imageScore(c, receipt.cli, web, receipt.stdio, receipt.batch);
      return { files, receipt: fingerprint(local), score };
    }
    assert.equal(receipt.sha256, reference.sha256);
    assert.equal(receipt.bytes, reference.bytes);
    for (const output of outputs) assert.equal(output.sha256, reference.sha256, "Export mismatch");
    return { files, receipt: fingerprint(local) };
  });
  for (const index of [0, 1]) assert.notEqual(records[0].files[index].sha256, records[1].files[index].sha256, "Need contrasting cases");
  assert.equal(cases[0].scorer, cases[1].scorer);
  if (records[0].score) {
    const [a,b] = records.map(r => r.score);
    assert(a.input !== b.input && a.truth !== b.truth, "Need distinct decoded fixtures");
    assert(!a.scores.some(x => b.scores.some(y => x.digest === y.digest)), "Constant output");
  }
  return records;
}

function main([action, directory, ...args]) {
  const root = realpathSync(directory);
  assert(!((root + sep).startsWith(realpathSync(".") + sep)), "Use an external trial directory");
  const path = name => join(root, name);
  const save = (name, value) => writeFileSync(path(name), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  if (action === "start") {
    const [url, outcome, ...options] = args;
    assert(outcome?.trim() && (!options.length || (options.length === 2 && options[0] === "--fixture")));
    const result = spawnSync(process.execPath, [helper("intake"), url, ...options], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    assert([0, 2].includes(result.status), "Intake failed");
    const intake = JSON.parse(result.stdout);
    save("intake.json", { ...intake, outcome });
    process.exitCode = result.status;
    return;
  }
  assert(!args.length && ["pack", "prove", "review"].includes(action));
  const intake = read(path("intake.json"));
  const { model, revision, status, blocked, source, outcome } = intake;
  assert(["candidate", "review"].includes(status) && !blocked.length && outcome?.trim() && /^[a-f0-9]{40}$/.test(revision));
  const prefix = "https://huggingface.co/api/models/";
  assert(typeof source === "string" && source.startsWith(prefix), "Fixture or missing live metadata");
  const [repo, ref] = source.slice(prefix.length).split("?")[0].split("/revision/");
  assert(repo.toLowerCase() === model.toLowerCase() && source === prefix + repo + (ref ? "/revision/" + ref : "") + "?blobs=true");
  const rights = read(path("rights.json"));
  const license = clearRights(intake, rights);
  assert(Array.isArray(rights.pins) && rights.pins.length);
  if (intake.graphs?.length) {
    assert(rights.pins.every(p => typeof p.name === "string" && p.name), "Include upstream filenames");
    assert(rights.pins.some(p => intake.graphs.some(g => g.file === p.name)), "Pin the selected graph");
  }
  for (const pin of rights.pins) {
    const upstream = intake.graphs?.find(g => g.file === pin.name);
    for (const tensor of upstream?.tensors ?? []) {
      const part = rights.pins.find(p => p.name === tensor.file);
      assert(part && (!tensor.sha256 || tensor.sha256 === part.sha256), "Missing or mismatched external tensor");
    }
    if (upstream?.sha256) assert.equal(pin.sha256, upstream.sha256, "Graph differs from pinned metadata");
  }
  const { cases, brief } = rights;
  if (brief !== undefined) validateBrief(brief);
  assert(Array.isArray(cases) && cases.length === 2);
  assert.equal(cases[0].scorer, cases[1].scorer);
  const clearance = [path("intake.json"), path("rights.json"), rights.licenseEvidence, license.file,
    ...cases.flatMap(c => [c.input, c.expected, ...(c.scorer !== undefined ? [c.modelOff] : []), ...(c.companion ? [c.companion] : [])])].map(fingerprint);
  if (action === "pack") {
    const packing = rights.pins.map(({ file, sha256 }) => JSON.parse(execFileSync(process.execPath, [helper("pack-check"), file, sha256])));
    save("baseline.json", { clearance, packing });
    return;
  }
  const baseline = read(path("baseline.json"));
  assert.deepEqual(clearance, baseline.clearance, "Rights or intake changed");
  assert.equal(baseline.packing.length, rights.pins.length);
  for (const [i, p] of baseline.packing.entries()) {
    assert(p.codec === "gzip" && p.sha256 === rights.pins[i].sha256 && p.bytes > 0 && p.bytes === p.decoded && p.packed > 0);
  }
  const checks = read(path("checks.json"));
  const { id, licenseEvidence, outputEvidence, modelOff, qualityEvidence, gaps } = checks;
  assert(typeof id === "string" && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id));
  assert(checks.model === model && checks.revision === revision && checks.rights === "pass" && checks.cpu === "pass");
  assert(licenseEvidence === rights.licenseEvidence);
  assert.equal(checks.scorer, cases[1].scorer);
  if (checks.scorer !== undefined) assert.equal(modelOff, cases[1].modelOff);
  const run = qualify(intake, checks, id);
  assert(run.input === cases[1].input && run.expected === cases[1].expected && rights.pins.some(p => p.sha256 === run.modelSha256));
  const basis = [...clearance, ...[path("checks.json"), checks.cpuEvidence, qualityEvidence, outputEvidence, modelOff].map(fingerprint)];
  assert.equal(new Set(basis.slice(-3).map(f => f.key)).size, 3, "Separate quality and ablation files");

  const stamp = { commit: candidate(id), baseline: fingerprint(path("baseline.json")), basis };
  const results = [];
  for (const [i, c] of cases.entries()) {
    const name = "case-" + i + ".json";
    if (action === "prove" && !existsSync(path(name))) {
      assert(/^[1-9]\d{3,4}$/.test(process.env.QA_PORT ?? ""), "Set a dedicated QA_PORT");
      const dir = mkdtempSync(path("run-"));
      const web = join(dir, "web" + extname(c.expected));
      execFileSync("npm", ["run", "qa", "--", "tests/qa/" + id + ".spec.mjs"], {
        stdio: "inherit", env: { ...process.env, TD_TRIAL_SCORER: c.scorer ?? "", TD_TRIAL_MODEL_OFF: c.modelOff ?? "", TD_TRIAL_COMPANION: c.companion || "", TD_TRIAL_INPUT: resolve(c.input), TD_TRIAL_EXPECTED: resolve(c.expected), TD_TRIAL_EXPORT: web },
      });
      if (c.scorer !== undefined) imageScore(c, web);
      else assert.equal(fingerprint(web).sha256, fingerprint(c.expected).sha256);
      const output = execFileSync(process.execPath, [helper("prove-local"), id, c.input, c.expected, dir,
        ...(c.companion ? [c.option, c.companion] : [])], { encoding: "utf8", env: { ...process.env, TD_TRIAL_SCORER: c.scorer ?? "", TD_TRIAL_MODEL_OFF: c.modelOff ?? "" } }).trim();
      const local = join(output, "proof.json");
      if (c.scorer !== undefined) {
        const receipt = read(local);
        imageScore(c, receipt.cli, web, receipt.stdio, receipt.batch);
      }
      assert.equal(candidate(id), stamp.commit);
      save(name, { ...stamp, web, local, download: fingerprint(web), proof: fingerprint(local) });
    }
    const { web, local, download, proof, ...record } = read(path(name));
    assert.deepEqual(record, stamp, "Stale proof");
    assert.deepEqual(download, fingerprint(web));
    assert.deepEqual(proof, fingerprint(local));
    results.push({ ...c, web, local });
  }
  for (const item of basis) assert.deepEqual(item, fingerprint(item.path));
  const evidence = inspect(id, results);
  if (action === "prove" && !existsSync(path("verified.json"))) save("verified.json", { stamp, evidence });
  assert.deepEqual(read(path("verified.json")), { stamp, evidence });
  if (action === "review") {
    assert(brief, "Unverified requirements. Freeze the brief in rights.json before packing.");
    const findings = existsSync(path("findings.json")) ? read(path("findings.json")) : [];
    const report = assess(brief, findings, evidence);
    console.log(brief.original, JSON.stringify(report, null, 2));
    if (!report.complete) {
      console.error("Incomplete review. Report missed and unverified requirements.");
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
    "Unverified here — rights judgment, model execution, semantic quality, delivery fallback, hosts, phone, batch resume, composition, telemetry and release QA.",
    "Other gaps — " + (gaps || "unspecified"), "No publication or release authorization.",
  ].join("\n\n"));
}
if (isMain(import.meta)) main(process.argv.slice(2));
