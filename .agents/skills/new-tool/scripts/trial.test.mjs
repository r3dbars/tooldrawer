import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, mkdtempSync, writeFileSync, rmSync, linkSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { findAuditLeak, workflowReview } from "./workflow.mjs";
import { assess } from "./requirements.mjs";
import { clearRights, contrast, exportExtension, fingerprint, imageScore, qualify, scoreEvidence } from "./evidence.mjs";
import { batchExport, localRequest, verifyLocal } from "./local-evidence.mjs";
import { findAdmittedRestrictions, findCopyleft } from "./rights-text.mjs";
import { inspect } from "./trial.mjs";

function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trial-test-")));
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

test("matching receipts cannot turn blank, cosmetic or copied companion outputs into proof", t => {
  const { pair, put } = setup(t);
  for (const fake of ["  \n", "\0\0", "source-1\r\n", "source-0", "shared lookup"]) {
    const hard = { ...pair(1, fake), companion: put("lookup", "shared lookup"), option: "--reference" };
    assert.throws(() => inspect("example", [pair(0), hard]), /empty|Pass-through|Copied/);
  }
});

test("batch evidence rejects skipped, stale, partial and redirected results even with a matching hash", t => {
  const { dir, put, pair } = setup(t);
  const { input, expected } = pair(0);
  const file = fingerprint(join(dir, "0-batch"));
  const facts = ({ sha256, bytes }) => ({ sha256, bytes });
  const id = "example";
  const saved = { tool: id, path: file.path, ...facts(file) };
  const item = { status: "succeeded", skipped: false, inputPath: input, outputs: [saved] };
  const record = { tool: id, itemDone: true, input: { path: input, ...facts(fingerprint(input)) }, output: facts(file) };
  const manifest = { kind: "tooldrawer-batch", state: "finished", steps: [id], items: [item],
    summary: { ok: true, total: 1, succeeded: 1, failed: 0, skipped: 0 }, checkpoints: { "0-batch": record } };
  const check = patch => {
    put("tooldrawer-batch.json", { ...manifest, ...patch });
    return batchExport(dir, id, input);
  };
  assert.deepEqual(check({}), file);
  assert.throws(() => batchExport(dir, id, input, ".csv"), /batch export extension/);
  for (const patch of [
    { state: "running" }, { steps: ["other"] }, { summary: { ...manifest.summary, skipped: 1 } },
    { items: [{ ...item, skipped: true }] }, { items: [item, item] }, { items: [{ ...item, outputs: [] }] },
    { items: [{ ...item, outputs: [{ ...saved, path: expected }] }] },
    { checkpoints: { "0-batch": { ...record, itemDone: false } } },
  ]) assert.throws(() => check(patch));
  put("0-input", "new input");
  assert.throws(() => check({}), /Stale batch input/);
  put("0-batch", "different output");
  assert.throws(() => check({}), /Batch export changed/);
});

test("local review checks the request and per-surface checkpoint before trusting the receipt", t => {
  const { dir, put, pair } = setup(t);
  const c = { ...pair(0), option: "--reference", companion: put("lookup", "shared lookup") };
  const id = "upscale", commit = "a".repeat(40);
  const requestKey = localRequest(id, c, commit);
  const out = join(dir, "proof-" + requestKey.slice(0, 12));
  mkdirSync(out);
  const verify = proof => verifyLocal(out, id, c, commit, proof);
  const cli = join(out, "cli");
  writeFileSync(cli, readFileSync(c.expected));
  const surfaces = { cli: fingerprint(cli) };
  const proof = { id, requestKey, cli, surfaces };
  const checkpoint = join(out, "checkpoint.json");
  writeFileSync(checkpoint, JSON.stringify({ requestKey, surfaces }));
  assert.throws(() => verify({ ...proof, requestKey: "old" }), /Stale local proof/);
  assert.throws(() => verify({ ...proof, cli: c.expected }), /Redirected/);
  writeFileSync(cli, "wrong");
  assert.throws(() => verify(proof), /Stale surface/);
  put("lookup", "changed");
  assert.throws(() => verify(proof), /Wrong proof directory/);
});

test("resumed row-label proofs require CSV on CLI, stdio and batch despite JSON truth", t => {
  const { dir, put } = setup(t);
  const id = "upscale", commit = "a".repeat(40); // Existing adapter file for the request fingerprint only.
  const c = { scorer: "row-labels", input: put("input.csv", "ID,Kind\na,A\nb,B\nc,"),
    expected: put("answers.json", [[2, "B"]]), modelOff: put("off.csv", "ID,Kind,Suggested Kind,Confidence\na,A,,\nb,B,,\nc,,A,61%") };
  const requestKey = localRequest(id, c, commit);
  const out = join(dir, "proof-" + requestKey.slice(0, 12));
  const batch = join(out, "batch");
  mkdirSync(batch, { recursive: true });
  const facts = ({ bytes, sha256 }) => ({ bytes, sha256 });
  function verify(cli = "cli.csv", stdio = "stdio.csv", name = "labels.csv") {
    const surfaces = {};
    const proof = { id, requestKey, surfaces };
    for (const [key, path] of Object.entries({ cli: join(out, cli), stdio: join(out, stdio), batch: join(batch, name) })) {
      writeFileSync(path, "ID,Kind,Suggested Kind,Confidence\na,A,,\nb,B,,\nc,,B,88%");
      surfaces[key] = fingerprint(path);
      proof[key] = path;
    }
    Object.assign(proof, facts(surfaces.cli));
    const saved = { tool: id, path: proof.batch, ...facts(surfaces.batch) };
    const record = { tool: id, itemDone: true, input: { path: c.input, ...facts(fingerprint(c.input)) }, output: facts(surfaces.batch) };
    writeFileSync(join(batch, "tooldrawer-batch.json"), JSON.stringify({
      kind: "tooldrawer-batch", state: "finished", steps: [id], checkpoints: { [name]: record },
      summary: { ok: true, total: 1, succeeded: 1, failed: 0, skipped: 0 },
      items: [{ status: "succeeded", skipped: false, inputPath: c.input, outputs: [saved] }],
    }));
    writeFileSync(join(out, "checkpoint.json"), JSON.stringify({ requestKey, surfaces }));
    verifyLocal(out, id, c, commit, proof);
  }
  verify();
  assert.throws(() => verify("cli.json"), /Redirected/);
  assert.throws(() => verify("cli.csv", "stdio.json"), /Redirected/);
  assert.throws(() => verify("cli.csv", "stdio.csv", "labels.txt"), /batch export extension/);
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
  const hold = put("rights-hold.json", { reason: "Tokenizer rights unresolved" });
  assert.match(run("pack").stderr, /Rights hold/);
  rmSync(hold);
  assert.equal(run("pack").status, 0);
  put("weights", "changed after packing");
  assert.match(run("pack").stderr, /Stale pin/);
  put("weights", "synthetic test bytes");
  put("license", { ...licenseReport(put, model, revision), terms: "Changed license terms" });
  assert.match(run("review").stderr, /Rights or intake changed/);
});

test("hard reference must be separate and model-off must miss", t => {
  const { put } = setup(t);
  const ref = put("ref", "expected");
  const cpu = put("cpu", "expected");
  const off = put("off", "baseline");
  contrast(ref, cpu, off);
  assert.throws(() => contrast(ref, cpu, put("cosmetic", " expected\r\n")), /also passes/);
  assert.throws(() => contrast(ref, cpu, put("blank", "  ")), /empty/);
  const json = put("result.json", { tag: "fruit", count: 1 });
  const same = put("cpu.json", { tag: "fruit", count: 1 });
  assert.throws(() => contrast(json, same, put("off.json", '{ "count": 1, "tag": "fruit" }')), /also passes/);
  assert.throws(() => contrast(put("fake.json", "truncated"), put("bad.json", "truncated"), off), /Invalid JSON/);
  assert.throws(() => contrast(ref, ref, off), /Independent/);
  assert.throws(() => contrast(ref, off, cpu), /missed/);
  assert.throws(() => contrast(ref, cpu, cpu), /also passes/);
});

test("punctuation scores marks at word boundaries and preserves spelling, case and layout", t => {
  const { put } = setup(t);
  const raw = "where is it i checked here\n\nlook again yes it is here";
  const truth = "Where is it? I checked here.\n\nLook again. Yes, it is here.";
  const exportText = truth.replace("Yes,", "Yes");
  const c = { input: put("in", raw), expected: put("truth", truth), scorer: "punctuation",
    modelOff: put("off", "Where is it i checked here.\n\nLook again yes it is here.") };
  const good = put("out", exportText);
  const { controls, scores } = scoreEvidence(c, good);
  assert.equal(scores[0].f1, 8 / 9);
  assert.equal(scores[0].missed, 1);
  assert.equal(controls[0].pass, false);
  assert.equal(imageScore(c, put("perfect", truth)).scores[0].f1, 1);
  for (const bad of ["", "  ", raw, truth.replace("it?", "it??"), truth.replace("here", "there"),
    truth.replace("again", "Again"), truth.replace("\n\n", " "), truth.replace("it?", "it?\u200b"),
    "Where is it. I checked here?\n\nLook again? Yes, it is here.", "Where, is, it? I, checked, here.\n\nLook, again. Yes, it, is, here."]) {
    assert.throws(() => scoreEvidence(c, put("bad", bad)));
  }
  assert.throws(() => scoreEvidence(c, good, put("other", truth)), /Cross-surface/);
  assert.throws(() => scoreEvidence(c, c.expected), /Reused/);
  assert.throws(() => scoreEvidence({ ...c, modelOff: put("near", exportText) }, good), /also passes/);
  assert.throws(() => scoreEvidence({ ...c, expected: put("wrong", truth.replace("it", "that")) }, good), /Word/);
  writeFileSync(good, Buffer.from([0xc0, 0x80]));
  assert.throws(() => scoreEvidence(c, good), /utf-8/i);
});

test("row labels score only complete aligned CSV suggestions against independent JSON answers", t => {
  const { put } = setup(t);
  const records = ['"a, ""b""",Red', '"two\nlines",Blue', "c,", "d,", "e,", "f,", "g,"];
  const answers = [[2, "Red"], [3, "Blue"], [4, "Red"], [5, "Blue"], [6, "Red"]];
  const table = predictions => ["Item,Class,Suggested Class,Confidence",
    ...records.map((row, i) => row + "," + (predictions[i - 2] ?? ","))].join("\n");
  const valid = table(["Red,80%", "Blue,100%", "Red,77%", "Blue,90%", "Blue,79%"]);
  const c = { scorer: "row-labels", input: put("in.csv", ["Item,Class", ...records].join("\r\n")),
    expected: put("reference.json", answers), modelOff: put("off.csv", table(Array(5).fill("Red,61%"))) };
  const good = put("out.csv", valid);
  const { controls, scores } = scoreEvidence(c, good);
  assert.equal(controls[0].accuracy, 0.6);
  assert.deepEqual([scores[0].accuracy, scores[0].sure, scores[0].sureRight], [0.8, 3, 3]);
  for (const bad of ["", "  ", "Item,Class", JSON.stringify(answers), valid + "\nextra,,,", valid.slice(0, valid.lastIndexOf("\n")),
    valid.replace("c,,", "c,Red,"), valid.replace("Class,Confidence", "Thing,Confidence"), valid.replace("Red,,", "Red,Red,95%"),
    valid.replace("c,,", "d,,"), valid.replace("Blue,79%", "Blue,80%"), valid.replace("Blue,90%", "Red,50%"),
    valid.replace("Red,77%", "Green,77%"), valid.replace("Red,77%", "=1+2,77%"), valid.replace("Red,77%", ",77%"),
    valid.replace('"two', 'bad"two'), valid.replace('lines"', 'lines"x'), valid.replace('lines"', 'lines'),
    ...["", "NaN", "101%", "-1%", "80", "89%oops", "Checked"].map(value => valid.replace("77%", value))]) {
    assert.throws(() => scoreEvidence(c, put("bad", bad)));
  }
  for (const refs of [[], {}, answers.slice(1), [...answers, answers[0]], [[1, "Red"], ...answers],
    [[2, "Green"], ...answers.slice(1)], [["2", "Red"], ...answers.slice(1)], [[2, "Red", 1], ...answers.slice(1)]]) {
    assert.throws(() => scoreEvidence({ ...c, expected: put("bad.json", refs) }, good));
  }
  assert.throws(() => scoreEvidence({ ...c, modelOff: put("passing", valid) }, good), /also passes/);
  assert.throws(() => scoreEvidence({ ...c, modelOff: put("junk", "not a table") }, good));
  assert.throws(() => scoreEvidence(c, good, put("other", valid.replace("79%", "70%"))), /Cross-surface/);
});

test("row labels preserve quoted line endings independently of CSV record separators", t => {
  const { put } = setup(t);
  const fields = ['"a, ""b""\r\nc"', '"a, ""b""\nc"', '"a, ""b""\rc"'];
  const input = items => ["Item,Class", "x,A", "y,B", ...items.map(item => item + ",")];
  const output = (items, label = "B") => ["Item,Class,Suggested Class,Confidence",
    "x,A,,", "y,B,,", ...items.map(item => item + ",," + label + ",90%")];
  const c = { scorer: "row-labels", input: put("in.csv", input(fields).join("\r\n")),
    expected: put("answers.json", [[2, "B"], [3, "B"], [4, "B"]]),
    modelOff: put("off.csv", output(fields, "A").join("\r")) };
  const good = put("out.csv", output(fields).join("\n"));
  const result = scoreEvidence(c, good);
  assert.equal(result.scores[0].right, 3);
  for (const separator of ["\r", "\n", "\r\n"]) {
    const exported = put("terminated.csv", output(fields).join(separator) + separator);
    assert.equal(scoreEvidence(c, exported).scores[0].right, 3);
  }
  // Fixture keys historically ignore newline style, even inside quoted cells.
  const lf = fields.map(() => fields[1]);
  const normalized = { ...c, input: put("lf.csv", input(lf).join("\n")),
    modelOff: put("lf-off.csv", output(lf, "A").join("\n")) };
  assert.equal(scoreEvidence(normalized, put("lf-out.csv", output(lf).join("\n"))).input, result.input);
  for (const [i, field] of fields.entries()) {
    for (const replacement of fields) {
      if (replacement === field) continue;
      const bad = put("duplicate.csv", output(fields.with(i, replacement)).join("\n"));
      assert.throws(() => scoreEvidence(c, bad), /Source row changed/);
    }
  }
  assert.throws(() => scoreEvidence({ ...c, modelOff: normalized.modelOff }, good), /Source row changed/);
});

test("two-case review reopens every scored export and rejects renamed or divergent results", t => {
  const { put } = setup(t);
  const make = topic => {
    const source = "is it " + topic + " yes it is";
    const raw = "Is it " + topic + "? Yes it is.";
    const cli = put(topic + "-cli.txt", raw);
    const { bytes, sha256 } = fingerprint(cli);
    const local = put(topic + "-local", { id: "example", bytes, sha256, cli,
      stdio: put(topic + "-stdio.txt", raw), batch: put(topic + "-batch.txt", raw) });
    return { scorer: "punctuation", input: put(topic + "-in", source), expected: put(topic + "-truth", raw.replace("Yes", "Yes,")),
      modelOff: put(topic + "-off", source + "."), web: put(topic + "-web.txt", raw), local };
  };
  const cases = [make("blue"), make("green")];
  const evidence = inspect("example", cases);
  assert(evidence.every(e => e.score.scores.length === 4 && e.score.scores.every(s => s.f1 === 0.8)));
  const wrong = put("green-web.json", readFileSync(cases[1].web, "utf8"));
  assert.throws(() => inspect("example", [cases[0], { ...cases[1], web: wrong }]), /export extension/);
  for (const surface of ["web", "cli", "stdio", "batch"]) {
    make("green");
    put("green-" + surface + ".txt", "Is it green? Yes, it is.");
    assert.throws(() => inspect("example", cases));
  }
});

test("only built-in scorer names can select an output type or compare evidence", t => {
  const { dir, put, pair } = setup(t);
  const c = pair(0);
  const marker = join(dir, "executed");
  const script = put("custom.mjs", 'import { writeFileSync } from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "ran");');
  for (const scorer of [script, "file://" + script, "__proto__", "constructor", "--eval", null, {}, ["punctuation"], ""]) {
    assert.throws(() => exportExtension({ scorer }));
    assert.throws(() => scoreEvidence({ ...c, scorer, modelOff: put("off", "baseline") }, c.web));
  }
  assert(!existsSync(marker));
  for (const [scorer, extension] of [["row-labels", ".csv"], ["punctuation", ".txt"], ["png-rmse", ".png"],
    ["ruled-page", ".png"], ["png-rgba-exact", ".png"], [undefined, ".json"]]) {
    assert.equal(exportExtension({ scorer, expected: "truth.json" }), extension);
  }
});

function licenseReport(put, model, revision) {
  const file = put("terms", "synthetic license text");
  return { model, revision, file, licenseSha256: fingerprint(file).sha256,
    card: "https://huggingface.co/" + model + "/tree/" + revision,
    flags: [], resolutions: [], terms: "Synthetic use only", dependencies: "Synthetic fixture only",
    trainingData: "Synthetic public domain dataset cleared for tests" };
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
  for (const qualityEvidence of [input, checks.modelOff, checks.cpuEvidence, put("placeholder", "TODO"),
    put("copied-notes", "label")]) {
    assert.throws(() => qualify(intake, { ...checks, qualityEvidence }, id), /quality/i);
  }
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

test("intake flags missing LICENSE, unknown datasets, and blocks NC training data in card/README", t => {
  const { put } = setup(t);
  const runIntake = (meta, extraArgs = []) => {
    const file = put("meta-" + Math.random().toString(36).slice(2) + ".json", meta);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./intake.mjs", import.meta.url)),
      meta.id, "--fixture", file, ...extraArgs], { encoding: "utf8" });
    return [result.status, JSON.parse(result.stdout)];
  };
  const base = {
    id: "example/doc-model", sha: "c".repeat(40), private: false, gated: false,
    pipeline_tag: "image-classification", cardData: { license: "apache-2.0" },
    siblings: [{ rfilename: "README.md", size: 100 }, { rfilename: "inference.onnx", size: 1200 }],
  };

  // Day 3 gap: Apache-2.0 card with README.md + ONNX but NO standalone LICENSE file -> review, not candidate.
  const [sNoLic, rNoLic] = runIntake({ ...base, readme: "Apache-2.0 document orientation classifier trained on synthetic office pages." });
  assert.equal(sNoLic, 0);
  assert.equal(rNoLic.status, "review");
  assert.ok(rNoLic.review.some(r => /Missing standalone LICENSE/i.test(r)));

  // Apache-2.0 boilerplate ("commercial and non-commercial use") must NOT falsely block,
  // while still flagging undisclosed training provenance when no datasets are declared.
  const [sBoiler, rBoiler] = runIntake({
    ...base,
    siblings: [...base.siblings, { rfilename: "LICENSE", size: 500 }],
    readme: "Permitted for commercial and non-commercial use under Apache-2.0.",
  });
  assert.equal(sBoiler, 0);
  assert.equal(rBoiler.status, "review");
  assert.deepEqual(rBoiler.blocked, []);
  assert.deepEqual(rBoiler.findings.explicitUseRestrictions, []);
  assert.ok(rBoiler.findings.unclearTrainingTerms.some(f => f.code === "undisclosed_training_data"));

  // Day 5a gap: MIT card trained on CubiCasa5K (via tags / model-index / README) -> hard block (exit 2).
  const readmeNc = put("README-nc.md", "# Floorplan\nTrained on CubiCasa5K (CC BY-NC 4.0 non-commercial research).");
  const [sNc, rNc] = runIntake({
    ...base, id: "example/floorplan", cardData: { license: "mit" }, tags: ["cubicasa5k"],
  }, ["--readme", readmeNc]);
  assert.equal(sNc, 2);
  assert.equal(rNc.status, "blocked");
  assert.ok(rNc.blocked.some(b => /CubiCasa5K/i.test(b)));
  assert.ok(rNc.blocked.some(b => /noncommercial/i.test(b)));

  // Day 5b gap: Apache-2.0 card with unknown dataset in README -> review flag.
  const [sUnk, rUnk] = runIntake({
    ...base, id: "example/barcodes",
    siblings: [...base.siblings, { rfilename: "LICENSE", size: 500 }],
    readme: "This model was fine-tuned on an unknown dataset.\n## Training and evaluation data\nMore information needed.",
  });
  assert.equal(sUnk, 0);
  assert.equal(rUnk.status, "review");
  assert.ok(rUnk.review.some(r => /unknown or undocumented/i.test(r)));
});

test("clearRights enforces trainingData provenance and separate non-trivial license text", t => {
  const { put } = setup(t);
  const model = "example/model", revision = "a".repeat(40), id = "example";
  const intake = { model, revision, review: [], blocked: [], status: "candidate" };
  const baseLic = licenseReport(put, model, revision);
  const input = put("in.txt", "sample");
  const weights = put("m.onnx", "synthetic weights");
  const out = put("out.txt", "label");
  const licPath = put("lic.json", baseLic);
  const cpuPath = put("cpu.json", {
    model, revision, id, backend: "cpu", elapsedMs: 5, input, expected: put("exp.txt", "label"),
    inputSha256: fingerprint(input).sha256, outputSha256: fingerprint(out).sha256,
    licenseSha256: fingerprint(licPath).sha256, modelFile: weights, modelSha256: fingerprint(weights).sha256,
  });
  const checks = {
    model, revision, id, cpu: "pass", rights: "pass", licenseEvidence: licPath,
    cpuEvidence: cpuPath, outputEvidence: out, qualityEvidence: put("q.md", "notes"), modelOff: put("off.txt", "other"),
  };
  qualify(intake, checks, id);

  // Missing or unresolved trainingData fails.
  for (const bad of [undefined, "short", "Fine-tuned on unknown dataset", "More information needed"]) {
    put("lic.json", { ...baseLic, trainingData: bad });
    put("cpu.json", { ...JSON.parse(readFileSync(cpuPath, "utf8")), licenseSha256: fingerprint(licPath).sha256 });
    assert.throws(() => qualify(intake, checks, id), /Unresolved review or training data/);
  }
  // Tiny dummy license text fails.
  const tiny = put("tiny.txt", "MIT");
  put("lic.json", { ...baseLic, file: tiny, licenseSha256: fingerprint(tiny).sha256 });
  put("cpu.json", { ...JSON.parse(readFileSync(cpuPath, "utf8")), licenseSha256: fingerprint(licPath).sha256 });
  assert.throws(() => qualify(intake, checks, id), /Missing or empty pinned license text/);
  // Pointing license.file at license-report.json itself fails.
  put("lic.json", { ...baseLic, file: licPath, licenseSha256: "0".repeat(64) });
  put("cpu.json", { ...JSON.parse(readFileSync(cpuPath, "utf8")), licenseSha256: fingerprint(licPath).sha256 });
  assert.throws(() => qualify(intake, checks, id), /separate from license report/);
});

test("rights cannot pass on a report that repeats its flags or admits a restriction", t => {
  const { put } = setup(t);
  const model = "example/model", revision = "a".repeat(40);
  const review = ["Verify missing graph sizes", "Inspect custom code requirements"];
  const good = ["Both graphs download at 4,120,332 bytes, matching the pinned pointers.", "example.py is a demo. No custom operators or auto_map."];
  const clear = (changes = {}) => clearRights({ model, revision, review, blocked: [], status: "review" }, {
    model, revision, rights: "pass",
    licenseEvidence: put("lic.json", { ...licenseReport(put, model, revision), flags: review, resolutions: good, ...changes }),
  });
  clear();
  for (const echo of [review[0], "Verified the missing graph sizes, all fine.", review[1], "Looked at everything carefully, no problems.", "Custom code looks legit to me."]) {
    assert.throws(() => clear({ resolutions: [echo, good[1]] }), /repeats its flag/, echo);
  }
  clear({ resolutions: [good[0], "No custom code."] });
  assert.throws(() => clear({ resolutions: [good[0], "  " + good[0].toUpperCase()] }), /copies another/);
  assert.throws(() => clear({ dependencies: "Decoder needs a signed enterprise agreement before launch." }), /dependencies records separate commercial permission/);
  assert.throws(() => clear({ trainingData: "Street scenes from Cityscapes plus our own drawings." }), /trainingData records Cityscapes/);
  assert.throws(() => clear({ resolutions: [good[0], "The demo code is released for university teaching."] }), /resolution 2 records limited-use/);
  // Naming a restriction to rule it out is honest evidence.
  clear({ terms: "MIT. Commercial and non-commercial use, modification and redistribution allowed with notice.",
    dependencies: "Runtime is MIT, with no proprietary parts. Doesn't need a separate commercial license.",
    trainingData: "CC0 drawings. Noncommercial images were removed before training.",
    resolutions: [good[0], "The CC BY-NC row belongs only to an older version. The pinned one is MIT."] });
});

test("a reciprocal license from any source stays on human hold, whatever the report says", t => {
  const { put } = setup(t);
  const model = "example/model", revision = "a".repeat(40);
  const mit = "MIT License\nPermission is hereby granted, free of charge.";
  const clear = (changes = {}, { intake = {}, licenseText = mit, rights = {} } = {}) => {
    const file = put("LICENSE", licenseText);
    return clearRights({ model, revision, status: "candidate", blocked: [], review: [], ...intake }, {
      model, revision, rights: "pass", ...rights,
      licenseEvidence: put("lic.json", { ...licenseReport(put, model, revision), file, licenseSha256: fingerprint(file).sha256,
        terms: "The pinned license allows use, modification and redistribution with attribution.",
        dependencies: "Tokenizer and runtime are MIT licensed.", trainingData: "Synthetic pages made by the authors.",
        flags: intake.review ?? [], resolutions: [], ...changes }) });
  };
  clear();
  const read = "Read the pinned LICENSE text at the listed revision, one file.";
  for (const [label, ...args] of [
    ["license file", {}, { licenseText: "GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007" }],
    ["lesser license file", {}, { licenseText: "GNU LESSER GENERAL PUBLIC LICENSE\nVersion 2.1" }],
    ["card label", {}, { intake: { license: "gpl-3.0" } }],
    ["card label list", {}, { intake: { license: ["mit", "agpl-3.0"] } }],
    ["custom license name", {}, { intake: { terms: { license_name: "cc-by-sa-4.0" } } }],
    ["intake flag", { resolutions: [read] }, { intake: { status: "review", review: ["Inspect terms and obligations for gpl-3.0"] } }],
    ["resolution", { resolutions: ["Card metadata says GPL-3.0 and the pinned file matches."] }, { intake: { status: "review", review: ["Missing, multiple or nonstandard licenses"] } }],
    ["dependency", { dependencies: "Links an AGPL-3.0 decoder." }],
    ["training data", { trainingData: "Encyclopedia text under CC BY-SA 4.0." }],
  ]) assert.throws(() => clear(...args), /Human hold: 1 rights decision open/, label);
  // One entry per component and license.
  assert.throws(() => clear({ dependencies: "Links an AGPL-3.0 decoder and a GPL-2.0 resampler." }, { intake: { license: "lgpl-3.0" } }),
    error => /3 rights decisions/.test(error.message) && ["AGPL-3.0", "GPL-2.0", "lgpl-3.0"].every(name => error.message.includes(name)));
  // Nothing an agent can write closes it.
  const approval = { decision: "approved", reviewer: "Project owner", basis: "Ships as a separate module with source linked from the licenses page." };
  for (const extra of [{ copyleftReview: approval }, { approved: true }, { humanReview: approval }]) {
    assert.throws(() => clear({ dependencies: "Links an AGPL-3.0 decoder.", ...extra }, { rights: extra }), /Human hold/);
  }
  assert.throws(() => clear({}, { licenseText: "Copyright 2026 Example Lab. All rights reserved." }), /Human hold/);
  clear({}, { licenseText: "Copyright 2026 Example Lab. All rights reserved.\nRedistribution and use in source and binary forms are permitted." });
  assert.throws(() => clear({}, { licenseText: "Creative Commons Attribution-NonCommercial 4.0 International" }), /Human hold/);

  // A label nobody has settled holds too, and packages sharing a license stay separate.
  for (const license of ["other", "gfdl", "creativeml-openrail-m", "llama3", "gemma", "cc-by-nd-4.0", "ofl-1.1"])
    assert.throws(() => clear({}, { intake: { license } }), /Human hold: 1/, license);
  for (const license of ["mit", "Apache-2.0", "bsd-3-clause", "cc-by-4.0", "cc0-1.0"]) clear({}, { intake: { license } });
  assert.throws(() => clear({ dependencies: "piper-phonemize is GPL-3.0. espeak-ng is GPL-3.0." }), /Human hold: 2/);
  assert.throws(() => clear({ dependencies: "This model competes with proprietary services. The decoder is proprietary." }), /proprietary terms/);
  clear({ dependencies: "This model competes with proprietary services. The runtime is MIT." });

  // The review sheet lists them even when rights.json says pass.
  const intake = put("intake.json", { model, revision, source: "fixture", status: "candidate", blocked: [], review: [], license: "gpl-3.0" });
  put("rights.json", { model, revision, rights: "pass", licenseEvidence: put("lic2.json", { dependencies: "Links an AGPL-3.0 decoder." }) });
  const sheet = spawnSync(process.execPath, [fileURLToPath(new URL("./review.mjs", import.meta.url)), intake, "label-note"], { encoding: "utf8" });
  assert.equal(sheet.status, 2);
  assert.match(sheet.stdout, /OPEN \[Model\] gpl-3.0, from card metadata/);
  assert.match(sheet.stdout, /OPEN \[Dependency\] AGPL-3.0, from dependencies: "Links an AGPL-3.0 decoder."/);
  assert.doesNotMatch(sheet.stdout, /\?td_probe=audit/);

  // The sheet runs the clearance checks, so a report that cannot clear shows no preview link.
  const plain = put("plain.json", { model, revision, source: "fixture", status: "candidate", blocked: [], review: [], license: "mit" });
  const good = licenseReport(put, model, revision);
  const run = licenseEvidence => {
    put("rights.json", { model, revision, rights: "pass", licenseEvidence });
    return spawnSync(process.execPath, [fileURLToPath(new URL("./review.mjs", import.meta.url)), plain, "label-note"], { encoding: "utf8" });
  };
  assert.equal(run(put("ok.json", good)).status, 0);
  for (const [label, changes] of [["restricted terms", { terms: "Weights are for noncommercial research only." }], ["disputed terms", { terms: "The license terms are disputed." }],
    ["other revision", { revision: "b".repeat(40) }], ["folder as license", { file: dirname(plain) }], ["no license file", { file: undefined }]]) {
    const bad = run(put("bad.json", { ...good, ...changes }));
    assert.equal(bad.status, 2, label + bad.stderr);
    assert.match(bad.stdout, /License report does not pass: /, label);
  }
  assert.equal(run(join(dirname(plain), "nowhere.json")).status, 2);
  const mapped = run(put("map.json", { ...good, dependencies: { phonemizer: "GPL-3.0" } }));
  assert.match(mapped.stdout, /OPEN \[Dependency\] GPL-3.0, from dependencies: "phonemizer: GPL-3.0"/);
});

test("reciprocal licenses are found by component, not by mention", () => {
  for (const text of ["Voice data is Creative Commons Attribution-ShareAlike 4.0.", "Decoder uses the GNU Lesser General Public License.", "Codec is GPLv3+.",
    "Phonemizer is GPL-3.0-or-later.", "Codec is under the Affero General Public License.", "Bundled codec carries EUPL-1.2.", "Bundled codec is SSPL.",
    "Icons are CC BY-SA 4.0.", "The GPL-3.0 license was removed from the bundle notices; the codec ships.", "GPL-3.0 license was removed from the notices but the codec still ships.",
    "GPL-3.0 was removed from the notices.", "No MIT version exists, GPL-3.0 or later applies.", "The app does not modify GPL-3.0 code that it bundles.",
    "The older version is GPL-3.0 and we ship it.", "The GPL-3.0 demo package was removed and is not shipped. The app downloads it on first use.",
    "Replaced the GPL decoder with an MIT wrapper.",
    // A "no" about something else rules nothing out.
    "No changes were made to the GPL-3.0 phonemizer we bundle.", "The app does not statically link the LGPL-2.1 ffmpeg build it ships.",
    "We never edited the MPL-2.0 files that ship in the worker.", "No attribution is needed for the GPL-3.0 phonemizer.",
    "Our MIT code is compatible with GPL-3.0 espeak-ng, which we bundle.", "The older release of espeak-ng is GPL-3.0 and is the one in the wasm.",
    "No GPL code except the phonemizer.", "The app does not run without the GPL phonemizer.", "It is unclear whether there is no GPL code.",
    "The GPL-3.0 phonemizer package was removed and is not shipped. The espeak-ng data files remain in the bundle.",
    "The phonemizer is under a reciprocal license.", "Licensed under GNU Public License v3.", "Phonemizer is G.P.L. v3.", "Phonemizer is CC-SA 4.0.",
    "The codec is under the Eclipse Public License 2.0.", "The map data is under the Open Database License.", "Fonts are under the SIL Open Font License 1.1.",
    "The model is under CreativeML Open RAIL-M.", "The codec is neither MIT nor BSD, it is GPL-3.0.",
    "The GPL-3.0 phonemizer package was removed and is not shipped. It is fetched from a CDN when the tool starts.",
    "The LGPL-2.1 decoder library was removed and is not shipped. Its source is compiled into decoder.wasm.",
    "The GPL-3.0 phonemizer package was removed and is not shipped. The phonemizer is fetched from a CDN when the tool starts.",
    "None of the other packages is GPL, the codec is.", "Not GPL, LGPL-2.1.", "The codec is under the Artistic License 2.0.",
    "The library is under the Business Source License 1.1.", "The Elastic License 2.0 covers the index code.", "Licensed under the GNU General\nPublic License."]) assert(findCopyleft(text).length, text);
  for (const text of ["Runtime is MIT, with no GPL code.", "The GPL-3.0 demo package was removed and is not shipped.", "Apache-2.0 is GPLv3 compatible.",
    "MIT is compatible with the GPL.", "The dependency tree has no GPL, LGPL or AGPL packages.", "None of the dependencies use GPL or AGPL.", "GPL: none.",
    "We checked for GPL code and found none.", "Older version was GPL-3.0; the pinned one is MIT.", "Dependencies are all MIT rather than GPL.",
    "Replaced the GPL decoder with an MIT one.", "CC BY 4.0, credit the authors.", "The sample implementation is public.",
    "No dependency carries GPL, LGPL or AGPL terms.", "MIT, which is compatible with both Apache-2.0 and GPL-3.0.", "MIT is compatible with GPL, LGPL and AGPL projects.",
    "Scanned 41 packages for GPL and AGPL: 0 matches.", "Every package is non-GPL.", "License scan: GPL 0, LGPL 0, MIT 14.", "No GPL-3.0 code ships.",
    "A rival tool, FooTTS, is AGPL-3.0. We only compared against its published numbers.", "Runs llama.cpp, which is MIT.",
    "The GPL-3.0 demo package was removed and is not shipped. The runtime is MIT and it is compiled to wasm.",
    "The GPL-3.0 demo package was removed and is not shipped. This tool is built with MIT code only.",
    "No dependencies are under the Eclipse Public License.", "Neither package is GPL.",
    "No GPL or other copyleft licenses were found.", "Neither GPL nor LGPL code is present.", "Nothing in the tree is GPL.", "The scan did not find any GPL packages."]) assert.deepEqual(findCopyleft(text), [], text);
});

test("restriction wording is judged clause by clause", () => {
  for (const text of ["Not permitted beyond noncommercial research.", "Code is not restricted, but the weights are research only.",
    "Unlike other models, this one is CC BY-NC.", "Commercial use and resale are not permitted.",
    "No commercial use.", "The license does not permit commercial use of the weights.", "This license forbids commercial use.",
    "Commercial use is allowed only with a paid license.", "Weights are for research use.",
    "The decoder cannot run without the proprietary SDK.", "We could not remove the CC BY-NC images.",
    "The older model is MIT and the current weights are CC BY-NC.", "The other checkpoints and the one we ship are CC BY-NC.",
    "None of the noncommercial terms were waived.", "Weights are licensed under CC BY-NC and commercial use needs a fee.", "Not MIT, CC BY-NC."]) {
    assert(findAdmittedRestrictions(text).length, text);
  }
  for (const text of ["Commercial use is not prohibited.", "Available for academic and commercial use.",
    "The validation split is used only for evaluation.", "Not trained on CelebA or Cityscapes.",
    "The LICENSE has no research-only, noncommercial, or field-of-use clauses.", "No Cityscapes, CelebA or Manga109 images.",
    "MIT license, so noncommercial limits do not apply.", "Licensed for personal, educational and commercial use.",
    "The license does not forbid commercial use."]) {
    assert.deepEqual(findAdmittedRestrictions(text), [], text);
  }
  for (const text of ["The non-commercial demo dependency was removed and is not shipped.",
    "We removed the noncommercial example package, and it is not bundled with the app.", "The proprietary demo SDK was removed from the build and is no longer included."]) {
    assert.deepEqual(findAdmittedRestrictions(text), [], text);
    assert(findAdmittedRestrictions(text, { trainingData: true }).length, "training data: " + text);
  }
  for (const text of ["The non-commercial demo dependency was removed.", "The non-commercial demo dependency is not shipped yet.",
    "The non-commercial demo dependency will be removed and is not shipped.", "It is unclear whether the non-commercial demo dependency was removed and is not shipped.",
    "The non-commercial demo dependency was removed and is not shipped, except on desktop.", "The non-commercial decoder is shipped in the bundle.",
    "The non-commercial demo dependency was removed and is not shipped. It was added back for video.",
    "The non-commercial model weights were removed and are not shipped."]) {
    assert(findAdmittedRestrictions(text).length, text);
  }
  for (const text of ["Commercial licensing is sold separately.", "Commercial users must buy a license.", "You must obtain a paid license for commercial use.",
    "Free for hobbyists; companies pay.", "Weights are for non-profit use.", "The CC BY-NC license was removed from the README but the weights are unchanged.",
    "No warranty, noncommercial or academic use.", "The older version is a CC BY-NC release and we ship it.",
    "The proprietary codec plugin was removed and is not included. Desktop builds download it on first run.", "The license terms are disputed.",
    "It is ambiguous which license covers the weights.", "We could not confirm the license of the decoder.", "Commercial use is allowed only with attribution and a paid license."]) {
    assert(findAdmittedRestrictions(text).length, text);
  }
  for (const text of ["Nothing prohibits commercial use.", "Commercial use requires no license fee.", "Commercial use is permitted, only with attribution.",
    "Commercial use is allowed only if the notice is kept.", "Replaced the proprietary tokenizer with an MIT one.",
    "The non-commercial demo dependency isn't shipped because it was removed.", "No CC BY-NC images were found and duplicates were removed.",
    "There are no conflicting terms.", "CC BY 4.0, credit the authors."]) {
    assert.deepEqual(findAdmittedRestrictions(text), [], text);
  }
  for (const text of ["No changes were made to the CC BY-NC images.", "The app does not edit the noncommercial decoder that it bundles."]) assert(findAdmittedRestrictions(text).length, text);
  for (const text of ["BSD-3-Clause. Copyright 2020 Example Lab. All rights reserved.", "The runtime is under The Unlicense."]) assert.deepEqual(findAdmittedRestrictions(text), [], text);
  for (const text of ["There is no license file for the tokenizer.", "The tokenizer repository does not include a license.", "The tokenizer is unlicensed.",
    "The README license and the LICENSE file do not match.", "MIT weights. All rights reserved by the tokenizer authors.", "The tokenizer has no license.", "No license was found for the tokenizer.", "The tokenizer license is not stated.",
    "The two license files disagree.", "All rights reserved by the tokenizer authors."]) assert(findAdmittedRestrictions(text).length, text);
  // Another version's terms do not excuse the data behind this one.
  assert(findAdmittedRestrictions("Other versions use a CC BY-NC corpus.", { trainingData: true }).length);
});

test("review flags missing artwork once a prototype qualifies, before the panel exists", t => {
  const { put } = setup(t);
  const intake = put("intake.json", { model: "example/model", revision: "a".repeat(40), source: "fixture", status: "candidate", blocked: [], review: [] });
  const review = () => spawnSync(process.execPath, [fileURLToPath(new URL("./review.mjs", import.meta.url)), intake, "label-note"], { encoding: "utf8" }).stdout;
  assert.doesNotMatch(review(), /switcher artwork/);
  put("checks.json", { id: "label-note", cpu: "pass" });
  assert.match(review(), /Missing switcher artwork public\/art\/tools\/label-note\.svg/);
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

test("rotation and png-rgba-exact prove rectangular lossless transforms without accepting copies", async t => {
  const { dir, put } = setup(t);
  const sharp = createRequire(new URL("../../../../packages/tooldrawer/package.json", import.meta.url))("sharp");
  const makePattern = (w, h, base) => {
    const buf = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      buf[i] = (base + x * 9) % 256;
      buf[i + 1] = (base + y * 7) % 256;
      buf[i + 2] = (base + (x + y) * 5) % 256;
      buf[i + 3] = 255;
    }
    return buf;
  };
  const rot90 = (src, w, h) => {
    const out = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const nx = h - 1 - y, ny = x;
      const di = (ny * h + nx) * 4;
      out[di] = src[si]; out[di + 1] = src[si + 1]; out[di + 2] = src[si + 2]; out[di + 3] = src[si + 3];
    }
    return { buf: out, w: h, h: w };
  };
  const savePng = async (name, rgba, w, h, { channels = 4, level = 6 } = {}) => {
    const file = join(dir, name + ".png");
    let data = rgba;
    if (channels === 3) {
      data = Buffer.alloc(w * h * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        data[j] = rgba[i]; data[j + 1] = rgba[i + 1]; data[j + 2] = rgba[i + 2];
      }
    }
    await sharp(data, { raw: { width: w, height: h, channels } }).png({ compressionLevel: level }).toFile(file);
    return file;
  };

  // Portrait 16x24 upright truth (RGB master), landscape 24x16 rotated input & unrotated baseline.
  const upright = makePattern(16, 24, 15);
  const rotated = rot90(upright, 16, 24);
  const truth = await savePng("truth", upright, 16, 24, { channels: 3, level: 9 });
  const input = await savePng("input-rot90", rotated.buf, 24, 16, { channels: 4, level: 6 });
  const off = await savePng("off-unrotated", rotated.buf, 24, 16, { channels: 4, level: 3 });
  const cli = await savePng("cli-upright", upright, 16, 24, { channels: 4, level: 6 });
  const web = await savePng("web-upright", upright, 16, 24, { channels: 4, level: 1 });

  const c = { scorer: "png-rgba-exact", input, expected: truth, modelOff: off };
  const scored = imageScore(c, cli, web);
  assert.equal(scored.mode, "png-rgba-exact");
  assert.equal(scored.controls[0].swapped, true);
  assert.equal(scored.scores[0].maxDiff, 0);
  assert.equal(scored.scores[1].max, 0);

  const reshaped = await savePng("reshaped", upright, 24, 16);
  assert.throws(() => imageScore({ ...c, input: reshaped }, cli), /Copied control pixels/);

  // Verbatim byte copy of truth MUST fail (even as a distinct file on disk).
  const copiedTruth = join(dir, "copied-truth.png");
  writeFileSync(copiedTruth, readFileSync(truth));
  assert.throws(() => imageScore(c, copiedTruth), /Copied reference PNG bytes/);
  assert.throws(() => imageScore(c, cli, copiedTruth), /Copied reference PNG bytes/);

  // Unrotated landscape output MUST fail dimension mismatch.
  const unrotatedOut = await savePng("bad-unrotated-out", rotated.buf, 24, 16, { channels: 4, level: 1 });
  assert.throws(() => imageScore(c, unrotatedOut), /Dimension mismatch/);

  // Wrong-sized control (neither equal nor 90-swapped) MUST fail.
  const badSizeIn = await savePng("bad-size-in", makePattern(17, 24, 10), 17, 24);
  assert.throws(() => imageScore({ ...c, input: badSizeIn }, cli), /Dimension mismatch/);

  // Wrong pixels (shifted by 4) MUST fail png-rgba-exact.
  const shifted = Buffer.from(upright);
  for (let i = 0; i < shifted.length; i += 4) shifted[i] = Math.min(255, shifted[i] + 4);
  const wrongPixels = await savePng("wrong-pixels", shifted, 16, 24, { channels: 4, level: 2 });
  assert.throws(() => imageScore(c, wrongPixels), /Missed independent reference/);

  // Same-size 180° rotation also works in png-rgba-exact and png-rmse still rejects copies.
  const rot180 = rot90(rotated.buf, 24, 16);
  const in180 = await savePng("in-180", rot180.buf, 16, 24, { channels: 4, level: 6 });
  const off180 = await savePng("off-180", rot180.buf, 16, 24, { channels: 4, level: 2 });
  assert.equal(imageScore({ scorer: "png-rgba-exact", input: in180, expected: truth, modelOff: off180 }, cli, web).scores[0].maxDiff, 0);
  // png-rmse allows rectangular swapped input/off too, while STILL rejecting pixel-identical truth copies.
  const noisy = Buffer.from(upright);
  for (let i = 0; i < noisy.length; i += 4) {
    noisy[i] = Math.min(255, noisy[i] + 4);
    noisy[i + 1] = Math.min(255, noisy[i + 1] + 4);
    noisy[i + 2] = Math.min(255, noisy[i + 2] + 4);
  }
  const noisyOut = await savePng("noisy-out", noisy, 16, 24, { channels: 4, level: 2 });
  assert.equal(imageScore({ scorer: "png-rmse", input, expected: truth, modelOff: off }, noisyOut).controls[0].swapped, true);
  assert.throws(() => imageScore({ scorer: "png-rmse", input, expected: truth, modelOff: off }, cli), /Copied or near-identical reference/);

  // Full inspect() with 2 contrasting rectangular png-rgba-exact cases passes.
  const upright2 = makePattern(20, 12, 90);
  const rot2 = rot90(upright2, 20, 12);
  const truth2 = await savePng("t2", upright2, 20, 12, { channels: 3, level: 9 });
  const in2 = await savePng("in2", rot2.buf, 12, 20);
  const off2 = await savePng("off2", rot2.buf, 12, 20, { level: 2 });
  const cli2 = await savePng("cli2", upright2, 20, 12, { level: 6 });
  const web2 = await savePng("web2", upright2, 20, 12, { level: 1 });
  const stdio1 = await savePng("stdio1", upright, 16, 24, { level: 5 });
  const batch1 = await savePng("batch1", upright, 16, 24, { level: 4 });
  const stdio2 = await savePng("stdio2", upright2, 20, 12, { level: 5 });
  const batch2 = await savePng("batch2", upright2, 20, 12, { level: 4 });
  const pair = [
    { ...c, web, local: put("r1", { id: "example", cli, ...fingerprint(cli), stdio: stdio1, batch: batch1 }) },
    { scorer: "png-rgba-exact", input: in2, expected: truth2, modelOff: off2, web: web2,
      local: put("r2", { id: "example", cli: cli2, ...fingerprint(cli2), stdio: stdio2, batch: batch2 }) },
  ];
  assert.equal(inspect("example", pair).length, 2);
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
  assert.equal(assess(brief, findings, []).complete, false);
  assert.equal(assess(brief, findings, evidence.slice(1)).complete, false);
  assert.equal(assess(brief, findings, [evidence[0], evidence[0]]).complete, false);
  const repeated = { ...findings[0], observation: "  Compare each exported label  " };
  assert.equal(assess(brief, [repeated, findings[1]], evidence).complete, false);
  for (const observation of ["Looks good!", "SAVE matching labels.", "compare EACH exported label", "OK"]) {
    assert.equal(assess(brief, [{ ...findings[0], observation }, findings[1]], evidence).complete, false);
  }
  const optionalOutput = { ...brief, requirements: [{ ...brief.requirements[0], mandatory: false }, brief.requirements[1]] };
  assert.equal(assess(optionalOutput, findings, evidence).complete, false);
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

test("review separates second-run downloads from local audit captures", t => {
  const { pair, put } = setup(t);
  const id = "example", commit = "1".repeat(40);
  const evidence = inspect(id, [pair(0), pair(1)]);
  const [sample, replacement] = evidence.map(e => e.files[2].sha256);
  const file = (name, data) => fingerprint(put(name, data));
  const labels = ["td_run_started", "td_run_finished.ready", "td_export.browser_started"];
  const surface = run => ({ probe: "audit", run, expected: labels, observed: labels });
  const web = surface("0123456789"), panel = surface("abcdef1234");
  const audit = changes => file("capture", { id, commit, web, panel, ...changes });
  const saved = file("retry", "label-17");
  const retained = file("retained-edit", "label-17");
  const afterLateSample = file("late-race", "result-1");
  const flow = { id, commit, sample, replacement, afterLateSample,
    comparison: "Source says seventeen, preview says seventy", correction: "Changed seventy to seventeen",
    reopened: "Parsed label equals seventeen", retryHint: "Choose a complete file",
    action: "edit", imperfect: file("mistake", "label-70"), corrected: file("target", "label-17"), failedSaveExports: 0,
    retained, retainedSha256: retained.sha256, saved, invalidExports: 0, invalidStatus: "error",
    recovered: file("recovery", "result-1"), audit: audit({}) };
  const review = changes => workflowReview({ ...flow, ...changes }, evidence, id, commit);
  const pass = { pass: true };
  assert.deepEqual(review({}), { output: pass, localAudit: pass });
  for (const mode of ["punctuation", "row-labels"]) {
    const scored = evidence.map(e => ({ ...e, score: { mode } }));
    assert.deepEqual(workflowReview(flow, scored, id, commit).output, pass);
    assert.equal(workflowReview({ ...flow, recovered: file("drift", "result-1 ") }, scored, id, commit).output.pass, false);
  }
  const rejectSaved = file("retry2", "result-1");
  const rejectRetained = file("retained2", "result-1");
  assert.deepEqual(review({ action: "reject", saved: rejectSaved,
    retained: rejectRetained, retainedSha256: rejectRetained.sha256 }).output, pass);
  for (const change of [
    { afterLateSample: file("late-stale", "result-0") },
    { afterLateSample: replacement }, // unbacked bare digest string
    { afterLateSample: evidence[1].files[2] }, // reused raw export inode
    { retained: undefined, retainedSha256: saved.sha256 }, // unbacked bare digest string
    { retained: saved, retainedSha256: saved.sha256 }, // reused saved inode
    { replacement: sample }, { comparison: "pass" }, { imperfect: saved },
    { reopened: flow.correction }, { failedSaveExports: 1 },
    { retained: file("retained-wrong", "result-1"), retainedSha256: replacement },
    { saved: flow.corrected }, { invalidExports: 1 }, { invalidStatus: "empty" },
    { recovered: evidence[1].files[2] }, { recovered: file("stale", "result-0") },
    { saved: file("unchanged", "result-1"), retained: file("ret-unchanged", "result-1"), retainedSha256: replacement },
    { saved: file("plausible", "label-71"), retained: file("other", "label-71"), retainedSha256: file("other2", "label-71").sha256 },
  ]) {
    const result = review(change);
    assert.equal(result.output.pass, false, JSON.stringify(change));
    assert.deepEqual(result.localAudit, pass);
  }
  assert.equal(review({ commit: "old" }).output.pass, false);
  // A commit that matches the workflow file can still be somebody's name.
  for (const text of ["Dana Example 555-0142", "abc1234"]) {
    const named = workflowReview({ ...flow, commit: text, audit: file("capture-named", { id, commit: text, web, panel }) }, evidence, id, text);
    assert.equal(named.localAudit.pass, false);
    assert.match(JSON.stringify(named.localAudit), /full commit hash/);
  }
  const impossibleOrder = ["td_export.browser_started", "td_run_finished.ready", "td_run_started"];
  const badRequestedOrder = ["td_run_started", "td_run_finished.ready", "td_export.browser_started", "td_export.requested"];
  for (const change of [
    { commit: "old" }, { panel: web }, { web: { ...web, probe: "production" } },
    { web: { ...web, observed: ["200"] } }, { panel: { ...panel, observed: labels.slice(1) } },
    { panel: { ...panel, expected: ["td_error"], observed: ["td_error"] } },
    { web: { ...web, observed: [...labels, "td_export.browser_started"] } },
    { web: { ...web, observed: impossibleOrder } },
    { panel: { ...panel, expected: impossibleOrder, observed: impossibleOrder } },
    { web: { ...web, expected: badRequestedOrder, observed: badRequestedOrder } },
    { stub: true },
    { web: { ...web, scripted: true } },
  ]) {
    const result = review({ audit: audit(change) });
    assert.deepEqual(result.output, pass);
    assert.equal(result.localAudit.pass, false, JSON.stringify(change));
  }
  assert.equal(review({}).localAudit.pass, false, "stale capture digest");
  put("retry", "tampered");
  assert.equal(review({}).output.pass, false);
});

test("an audit capture holds only known fields, fixed labels and audit addresses", () => {
  const labels = ["td_run_started", "td_run_finished.ready", "td_export.browser_started"];
  const surface = run => ({ probe: "audit", run, expected: labels, observed: labels });
  const base = { id: "example", commit: "1".repeat(40), web: surface("0123456789"), panel: surface("abcdef1234-panel") };
  const leak = (web = {}, root = {}) => {
    const capture = { ...base, ...root, web: { ...base.web, ...web } };
    return findAuditLeak(capture, JSON.stringify(capture, null, 2) + "\n");
  };
  for (const web of [{}, { url: "https://tooldrawer.app/example?td_probe=audit" }, { route: "https://tooldrawer.app/voice?td_probe=audit&td_qa_run=0123456789" },
    { url: "http://127.0.0.1:58121/?td_probe=audit" }, { url: "https://tooldrawer.app/mcp/claude?td_probe=audit" },
    { blockedObserved: ["td_run_started", "td_run_finished.blocked"], invalidObserved: ["td_run_finished.error"], deniedObserved: ["td_export.declined"] },
    { invalidObserved: ["td_error.input_read"] }]) assert.equal(leak(web), null, JSON.stringify(web));
  const secret = "Dana";
  for (const web of [{ note: "call 555-0142" }, { note: secret }, { note: 5550142 }, { note: null }, { [secret]: true }, { meta: { a: [secret] } },
    { blockedObserved: [secret] }, { blockedObserved: ["td_call_dana"] }, { observed: [...labels, "td_export.dana"] }, { blockedObserved: { note: secret } },
    { url: "https://tooldrawer.app/dana?td_probe=audit" }, { url: "https://tooldrawer.app/voice?td_probe=audit&td_qa_run=dana" },
    { url: "https://tooldrawer.app/voice?td_probe=audit&q=dana" }, { url: "https://dana@tooldrawer.app/voice?td_probe=audit" },
    { url: "https://tooldrawer.app/voice?td_probe=audit#dana" }, { url: "https://example.com/voice?td_probe=audit" }, { url: secret }]) {
    const reason = leak(web);
    assert(reason, JSON.stringify(web));
    assert.doesNotMatch(reason, /dana|555/i, "the reason must not repeat the content");
  }
  assert(leak({}, { note: secret }));
  assert(leak({}, { panel: [secret] }));
  // The first of two equal keys disappears when the file is parsed.
  const hidden = JSON.stringify(base).replace('"probe"', '"run":"Dana","probe"');
  assert.deepEqual(JSON.parse(hidden), base);
  assert(findAuditLeak(JSON.parse(hidden), hidden));
});
