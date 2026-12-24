import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, mkdtempSync, writeFileSync, rmSync, linkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { assess } from "./requirements.mjs";
import { contrast, fingerprint, imageScore, qualify } from "./evidence.mjs";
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
  const brief = { original: "Extract a label", requirements: [{ instruction: "Extract a label", check: "Read both exports", mandatory: true }] };
  const rights = { brief, model, revision, cases: [pair(0), pair(1)], rights: "pass", licenseEvidence: put("license", licenseReport(put, model, revision)), pins: [{ file, sha256: "0".repeat(64) }] };
  put("rights.json", { ...rights, brief: { ...brief, requirements: [] } });
  assert.match(run("pack").stderr, /Map every instruction/);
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

test("PNG proof scores independent pixels, rejects bypasses and keeps exact mode strict", async t => {
  const { dir, put } = setup(t);
  const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const png = async (name, offset, level = 1, width = 16) => {
    const file = join(dir, name + ".png");
    const raw = Buffer.from(Array.from({ length: width * 16 * 3 }, (_, i) => offset + Math.floor(i/3) % 100));
    await sharp(raw, { raw: { width, height: 16, channels: 3 } }).png({ compressionLevel: level }).toFile(file);
    return file;
  };
  const c = { scorer: "png-rmse", input: await png("input", 80), expected: await png("truth", 5), modelOff: await png("off", 32) };
  const cli = await png("cli", 9), web = await png("web", 9, 9);
  assert.notEqual(fingerprint(cli).sha256, fingerprint(web).sha256);
  assert.equal(imageScore(c, cli, web).scores[1].max, 0);
  assert.throws(() => contrast(c.expected, cli, c.modelOff), /missed/);
  for (const bad of [c.expected, await png("copy", 5, 9), await png("pass", 80), await png("wrong", 11),
    await png("size", 9, 1, 17), put("fake", "invalid")]) assert.throws(() => imageScore(c, cli, bad));
  assert.throws(() => imageScore({ ...c, scorer: "custom" }, cli));
  assert.throws(() => imageScore({ ...c, modelOff: web }, cli), /also passes/);
  const make = async (id, base) => {
    const path = name => png(id + name, base + 5);
    const cli = await path("cli");
    const { bytes, sha256 } = fingerprint(cli);
    return { scorer: c.scorer, input: await png(id+"input", base+60), expected: await png(id+"ref", base),
      modelOff: await png(id+"off", base+32), web: await path("web"),
      local: put(id+"receipt", { id: "example", cli, bytes, sha256, stdio: await path("stdio"), batch: await path("batch") }) };
  };
  const pair = [await make("a", 10), await make("b", 40)];
  assert.equal(inspect("example", pair).length, 2);
  const receipt = JSON.parse(readFileSync(pair[1].local));
  put("breceipt", { ...receipt, bytes: 1 });
  assert.throws(() => inspect("example", pair));
  put("breceipt", receipt);
  await png("bstdio", 49);
  assert.throws(() => inspect("example", pair), /Cross-encoder/);
});

test("review binds observable requirements to saved files and blocks omissions and stale claims", t => {
  const { pair, put } = setup(t);
  const evidence = inspect("example", [pair(0), pair(1)]);
  const brief = { original: "Save matching labels. No upload.", requirements: [
    { instruction: "Save matching labels", mandatory: true, check: "Compare each exported label" },
    { instruction: "No upload", mandatory: true, check: "Inspect network capture" },
  ] };
  const findings = [{ instruction: "Save matching labels", status: "pass", observation: "Both labels match the reference",
    files: evidence.map(e => e.files[2]) }];
  assert.equal(assess(brief, findings, evidence).complete, false);
  findings.push({ instruction: "No upload", status: "missed", observation: "Capture missing", files: [] });
  assert.equal(assess(brief, findings, evidence).rows[1].status, "missed");
  Object.assign(findings[1], { status: "pass", observation: "Zero requests in capture", files: [fingerprint(put("capture", "[]"))] });
  assert.equal(assess(brief, findings, evidence).complete, true);
  findings[0].files.pop();
  assert.equal(assess(brief, findings, evidence).complete, false);
  put("capture", "changed");
  assert.throws(() => assess(brief, findings, evidence), /Stale/);
});

test("dependency reuse checks both locks before cloning and refuses existing installs", { skip: process.platform !== "darwin" }, t => {
  const { dir, put } = setup(t);
  const src = join(dir, "trusted");
  for (const root of [src, dir]) for (const part of [".", "packages/tooldrawer"]) {
    const folder = join(root, part);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "package.json"), '{"name":"example","version":"1.0.0"}');
    writeFileSync(join(folder, "package-lock.json"), '{"lockfileVersion":3,"packages":{}}');
    if (root === src) {
      mkdirSync(join(folder, "node_modules"));
      writeFileSync(join(folder, "node_modules/.package-lock.json"), '{"packages":{}}');
    }
  }
  const clone = () => spawnSync(process.execPath, [fileURLToPath(new URL("./dependencies.mjs", import.meta.url)), src],
    { cwd: dir, encoding: "utf8" });
  const lock = "packages/tooldrawer/package-lock.json";
  put(lock, "{}");
  assert.match(clone().stderr, /Dependency mismatch/);
  assert(!existsSync(join(dir, "node_modules")));
  put(lock, readFileSync(join(src, lock), "utf8"));
  const result = clone();
  assert.equal(result.status, 0, result.stderr);
  assert.match(clone().stderr, /Refusing existing/);
  put("node_modules/.package-lock.json", "changed");
  assert.equal(readFileSync(join(src, "node_modules/.package-lock.json"), "utf8"), '{"packages":{}}');
});
