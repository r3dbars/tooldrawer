import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, linkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { contrast, fingerprint, qualify } from "./evidence.mjs";
import { inspect } from "./trial.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "trial-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const run = (action, ...args) => spawnSync(process.execPath,
    [fileURLToPath(new URL("./trial.mjs", import.meta.url)), action, dir, ...args], { encoding: "utf8" });
  const pair = (i, value = "result-" + i) => {
    const input = put(i + "-input", "source-" + i);
    const expected = put(i + "-ref", value);
    const { bytes, sha256 } = fingerprint(expected);
    const local = put(i + "-receipt", { id: "example", bytes, sha256,
      cli: put(i + "-cli", value), stdio: put(i + "-stdio", value), batch: put(i + "-batch", value) });
    return { input, expected, local, web: put(i + "-web", value) };
  };
  return { dir, put, pair, run };
}

test("reopens each surface and rejects reused, changed or empty files", t => {
  const { pair, put } = setup(t);
  for (const surface of ["web", "cli", "stdio", "batch"]) {
    const cases = [pair(0), pair(1)];
    assert.equal(inspect("example", cases).length, 2);
    put("1-" + surface, "wrong");
    assert.throws(() => inspect("example", cases), /Export mismatch/);
    put("1-" + surface, "");
    assert.throws(() => inspect("example", cases), /empty/);
  }
  const cases = [pair(0), pair(1)];
  rmSync(cases[0].web);
  linkSync(cases[0].expected, cases[0].web);
  assert.throws(() => inspect("example", cases), /Reused/);
});

test("rejects pass-through, constant outputs and unrelated receipts", t => {
  const { pair } = setup(t);
  assert.throws(() => inspect("example", [pair(0), pair(1, "source-1")]), /Pass-through/);
  assert.throws(() => inspect("example", [pair(0), pair(1, "result-0")]), /contrasting/);
  assert.throws(() => inspect("other", [pair(0), pair(1)]));
});

test("offline intake preserves outcome, refuses promotion and overwrite", t => {
  const { dir, put, run } = setup(t);
  const fixture = put("metadata", { id: "example/model", sha: "a".repeat(40), private: false, gated: false });
  const start = () => run("start", "https://huggingface.co/example/model", "Extract a label", "--fixture", fixture);
  assert.equal(start().status, 0);
  assert.equal(JSON.parse(readFileSync(join(dir, "intake.json"))).outcome, "Extract a label");
  assert.match(start().stderr, /EEXIST/);
  assert.match(run("pack").stderr, /Fixture/);
});

test("lossless pack binds reviewed pins and fails on digest mismatch", t => {
  const { put, run, pair } = setup(t);
  const model = "example/model", revision = "b".repeat(40);
  put("intake.json", { model, revision, source: "https://huggingface.co/api/models/example/model/revision/main?blobs=true",
    outcome: "Extract a label", review: [], blocked: [], status: "candidate" });
  const file = put("weights", "synthetic test bytes");
  const rights = { model, revision, cases: [pair(0), pair(1)], rights: "pass", licenseEvidence: put("license", licenseReport(put, model, revision)), pins: [{ file, sha256: "0".repeat(64) }] };
  put("rights.json", rights);
  assert.match(run("pack").stderr, /failed verification/);
  rights.pins[0].sha256 = fingerprint(file).sha256;
  put("rights.json", rights);
  assert.equal(run("pack").status, 0);
  put("license", { ...licenseReport(put, model, revision), terms: "Changed license terms" });
  assert.match(run("review").stderr, /Rights or intake changed/);
});

test("hard reference must be separate and model-off must miss", t => {
  const { put } = setup(t);
  const ref = put("ref", "expected");
  const cpu = put("cpu", "expected");
  const off = put("off", "baseline");
  contrast(ref, cpu, off);
  assert.throws(() => contrast(ref, ref, off), /Independent/);
  assert.throws(() => contrast(ref, off, cpu), /missed/);
  assert.throws(() => contrast(ref, cpu, cpu), /also passes/);
});

function licenseReport(put, model, revision) {
  const file = put("terms", "synthetic license text");
  return { model, revision, file, licenseSha256: fingerprint(file).sha256,
    card: "https://huggingface.co/" + model + "/tree/" + revision,
    flags: [], resolutions: [], terms: "Synthetic use only", dependencies: "Synthetic fixture only" };
}

test("scaffold gate rejects unrelated files, open review, stale identity and swapped outputs", t => {
  const { put } = setup(t);
  const model = "example/model", revision = "a".repeat(40), id = "example";
  const intake = { model, revision, review: [], blocked: [], status: "candidate" };
  const checks = { model, revision, id, cpu: "pass", rights: "pass", licenseEvidence: put("license", "unrelated"),
    outputEvidence: put("output", "label"), qualityEvidence: put("quality", "checked"), modelOff: put("off", "other") };
  assert.throws(() => qualify(intake, checks, id));
  const license = licenseReport(put, model, revision);
  put("license", license);
  const input = put("input", "sample");
  const modelFile = put("model", "synthetic weights");
  const run = { model, revision, id, backend: "cpu", elapsedMs: 10, input, expected: put("reference", "label"),
    inputSha256: fingerprint(input).sha256, outputSha256: fingerprint(checks.outputEvidence).sha256,
    licenseSha256: fingerprint(checks.licenseEvidence).sha256, modelFile, modelSha256: fingerprint(modelFile).sha256 };
  checks.cpuEvidence = put("run", run);
  qualify(intake, checks, id);
  assert.throws(() => qualify({ ...intake, status: "review", review: ["Inspect graph"] }, checks, id), /flags/);
  put("run", { ...run, revision: "b".repeat(40) });
  assert.throws(() => qualify(intake, checks, id), /identity/);
  put("run", run);
  put("model", "swapped");
  assert.throws(() => qualify(intake, checks, id), /weight digest/);
  put("model", "synthetic weights");
  put("output", "dry run log");
  assert.throws(() => qualify(intake, checks, id));
});

test("intake checks every label and separates architecture flags from graph sidecars", t => {
  const {put} = setup(t);
  const scan = cardData => {
    const file = put("metadata.json",{id:"example/model",sha:"b".repeat(40),private:false,gated:false,cardData,
      siblings:["model_qint8_arm64.onnx","model_q4.onnx","model_q4.onnx_data","LICENSE","NOTICE.txt","tokenizer.json",
        "preprocessor_config.json","generation_config.json","tokenizer_config.json","sentencepiece.bpe.model"]
        .map((rfilename,i) => ({rfilename,size:i+1}))});
    const result = spawnSync(process.execPath,[fileURLToPath(new URL("./intake.mjs",import.meta.url)),
      "example/model","--fixture",file],{encoding:"utf8"});
    return [result.status,JSON.parse(result.stdout)];
  };
  for (const license of [["mit","cc-by-nc-4.0"],["noncommercial","apache-2.0"]])
    assert.equal(scan({license})[0],2);
  const [exit,report] = scan({license:"other",license_name:"geo-restricted",license_link:"LICENSE",base_model:"example/base",datasets:["example/data"]});
  assert.equal(exit,0);
  assert.equal(report.status,"review");
  for (const field of ["license_name","license_link","base_model","datasets","arm64"])
    assert.ok(report.review.some(s => s.includes(field)));
  assert.deepEqual(report.notices,["LICENSE","NOTICE.txt"]);
  assert.deepEqual(report.support.map(f => f.file), ["tokenizer.json", "preprocessor_config.json",
    "generation_config.json", "tokenizer_config.json", "sentencepiece.bpe.model"]);
  assert.equal(report.graphs[1].graphBytes,5);
  assert.equal(report.graphs[0].tensors.length,0);
  assert.equal(report.review.some(s => s.includes("pickle")),false);
});

test("a blocked intake or later rights stop offers no preview or review session", t => {
  const { put } = setup(t);
  for (const status of ["blocked", "review"]) {
    const intake = put("intake.json", { model: "example/model", revision: "a".repeat(40), source: "fixture",
      status, blocked: status === "blocked" ? ["Access blocked"] : [], review: ["Check tokenizer rights"] });
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./review.mjs", import.meta.url)),
      intake, "label-note", ...(status === "review" ? ["--blocked"] : [])], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Check tokenizer rights/);
    assert.match(result.stdout, /No preview or export verified/);
    assert.doesNotMatch(result.stdout, /td_probe|founder review|export — pending/);
  }
});
