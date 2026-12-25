import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, existsSync, writeFileSync, rmSync, linkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { workflowReview } from "./workflow.mjs";
import { assess } from "./requirements.mjs";
import { contrast, fingerprint, imageScore, qualify } from "./evidence.mjs";
import { batchExport, localRequest, verifyLocal } from "./local-evidence.mjs";
import { inspect } from "./trial.mjs";
import { setup } from "./trial-fixture.mjs";
import "./trial-proof-cases.mjs";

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
  assert.ok(rNoLic.findings.missingFiles.some(f => f.code === "missing_license_file"));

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
  assert.ok(rNc.findings.explicitUseRestrictions.some(f => f.code === "noncommercial_dataset" && f.severity === "blocked"));
  assert.ok(rNc.findings.explicitUseRestrictions.some(f => f.code === "readme_noncommercial_restriction" && f.severity === "blocked"));

  // Day 5b gap: Apache-2.0 card with unknown dataset in README -> review flag under unclearTrainingTerms.
  const [sUnk, rUnk] = runIntake({
    ...base, id: "example/barcodes",
    siblings: [...base.siblings, { rfilename: "LICENSE", size: 500 }],
    readme: "This model was fine-tuned on an unknown dataset.\n## Training and evaluation data\nMore information needed.",
  });
  assert.equal(sUnk, 0);
  assert.equal(rUnk.status, "review");
  assert.ok(rUnk.review.some(r => /unknown or undocumented/i.test(r)));
  assert.ok(rUnk.findings.unclearTrainingTerms.some(f => f.code === "unknown_training_dataset"));
});

test("intake distinguishes unresolved evidence, missing files, unclear training terms and explicit use restrictions", t => {
  const { dir, put, run } = setup(t);
  const runIntake = (meta, extraArgs = []) => {
    const file = put("case-" + Math.random().toString(36).slice(2) + ".json", meta);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./intake.mjs", import.meta.url)),
      meta.id, "--fixture", file, ...extraArgs], { encoding: "utf8" });
    const parsed = JSON.parse(result.stdout);
    const allFindings = Object.values(parsed.findings).flat();
    for (const msg of parsed.blocked) assert.ok(allFindings.some(f => f.severity === "blocked" && f.message === msg), "Unclassified block: " + msg);
    for (const msg of parsed.review) assert.ok(allFindings.some(f => f.severity === "review" && f.message === msg), "Unclassified review: " + msg);
    return [result.status, parsed];
  };
  const codes = (report, cat) => report.findings[cat].map(f => f.code);

  // Minimal candidate fixture without README or runtime config keeps candidate status (smoke.mjs contract).
  const [sCand, rCand] = runIntake({
    id: "example/labels", sha: "a".repeat(40), private: false, gated: false,
    pipeline_tag: "text-classification", cardData: { license: "mit" },
    siblings: [{ rfilename: "model.onnx", size: 1200 }, { rfilename: "LICENSE", size: 120 }],
  });
  assert.equal(sCand, 0);
  assert.equal(rCand.status, "candidate");
  assert.deepEqual(Object.values(rCand.findings).flat(), []);

  // Case 1 (embedder pattern): missing LICENSE, mixed + unlisted README table datasets, arch ONNX + custom .py.
  const readmeEmbed = put("embed-readme.md", [
    "# Embedder",
    "| Dataset | Paper | Pairs |",
    "| --- | --- | --- |",
    "| [Forum Archive](https://huggingface.co/datasets/example/forum_xml) (Title, Body) | - | 100 |",
    "| [Public Comments (2015-2018)](https://example.com/comments) | - | 500 |",
    "| [Caption Corpus](https://example.com/captions) | - | 200 |",
    "| **Total** | | **800** |",
  ].join("\n"));
  const [sEmbed, rEmbed] = runIntake({
    id: "example/embed-mini", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "sentence-similarity", library_name: "sentence-transformers",
    cardData: { license: "apache-2.0", base_model: ["example/base-mini"], datasets: ["example/forum_xml", "example/qa_pairs"] },
    siblings: [
      { rfilename: "README.md", size: 400 }, { rfilename: "config.json", size: 200 },
      { rfilename: "tokenizer.json", size: 1000 }, { rfilename: "onnx/model.onnx", size: 90_000_000 },
      { rfilename: "onnx/model_qint8_arm64.onnx", size: 23_000_000 }, { rfilename: "pytorch_model.bin", size: 90_000_000 },
      { rfilename: "train_script.py", size: 500 },
    ],
  }, ["--readme", readmeEmbed]);
  assert.equal(sEmbed, 0);
  assert.equal(rEmbed.status, "review");
  assert.deepEqual(codes(rEmbed, "explicitUseRestrictions"), []);
  assert.ok(codes(rEmbed, "missingFiles").includes("missing_license_file"));
  assert.ok(!codes(rEmbed, "missingFiles").includes("missing_tokenizer_files"));
  assert.ok(codes(rEmbed, "unclearTrainingTerms").includes("card_base_model"));
  assert.ok(codes(rEmbed, "unclearTrainingTerms").includes("card_datasets"));
  const unlistedFinding = rEmbed.findings.unclearTrainingTerms.find(f => f.code === "readme_unlisted_training_datasets");
  assert.ok(unlistedFinding);
  assert.match(unlistedFinding.evidence, /Public Comments/);
  assert.match(unlistedFinding.evidence, /Caption Corpus/);
  assert.doesNotMatch(unlistedFinding.evidence, /Forum Archive/);
  assert.ok(codes(rEmbed, "unresolvedEvidence").includes("arch_specific_graph"));
  assert.ok(codes(rEmbed, "unresolvedEvidence").includes("custom_code"));

  // Case 2 (NER table pattern): NC only on older variants stays blocked (no lowering) as unresolvedEvidence,
  // while the older variant itself blocks as explicitUseRestrictions.
  const readmeTable = put("ner-readme.md", [
    "# Entity Tagger",
    "## Available models",
    "| Release | Model Name | License |",
    "| - | - | - |",
    "| v0 | [example/ner-base](https://huggingface.co/example/ner-base) | cc-by-nc-4.0 |",
    "| v1 | [example/ner-small-v1](https://huggingface.co/example/ner-small-v1) | cc-by-nc-4.0 |",
    "| v2.1 | [example/ner-small-v2.1](https://huggingface.co/example/ner-small-v2.1) | apache-2.0 |",
  ].join("\n"));
  const nerBase = {
    sha: "2".repeat(40), private: false, gated: false,
    pipeline_tag: "token-classification", library_name: "nerlib",
    cardData: { license: "apache-2.0", datasets: ["example/ner-corpus"] },
    siblings: [
      { rfilename: "README.md", size: 300 }, { rfilename: "ner_config.json", size: 200 },
      { rfilename: "pytorch_model.bin", size: 600_000_000 },
    ],
  };
  const [sV21, rV21] = runIntake({ ...nerBase, id: "example/ner-small-v2.1" }, ["--readme", readmeTable]);
  assert.equal(sV21, 2);
  assert.equal(rV21.status, "blocked");
  assert.deepEqual(codes(rV21, "explicitUseRestrictions"), []);
  const otherVar = rV21.findings.unresolvedEvidence.find(f => f.code === "readme_other_variant_nc_mention");
  assert.ok(otherVar && otherVar.severity === "blocked");
  assert.match(otherVar.evidence, /v0.*v1/);
  for (const code of ["missing_license_file", "missing_safe_weights", "missing_onnx_graph", "missing_tokenizer_files"])
    assert.ok(codes(rV21, "missingFiles").includes(code), "Expected missingFiles." + code);
  assert.ok(codes(rV21, "unclearTrainingTerms").includes("card_datasets"));

  const [sV1, rV1] = runIntake({ ...nerBase, id: "example/ner-small-v1" }, ["--readme", readmeTable]);
  assert.equal(sV1, 2);
  assert.equal(rV1.status, "blocked");
  assert.ok(rV1.findings.explicitUseRestrictions.some(f => f.code === "readme_noncommercial_restriction" && f.severity === "blocked"));
  assert.ok(!codes(rV1, "unresolvedEvidence").includes("readme_other_variant_nc_mention"));

  // Case 3 (language detector pattern): safetensors > 25 MB, no ONNX, no LICENSE, tokenizer present.
  const [sLang, rLang] = runIntake({
    id: "example/lang-detect", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "text-classification", library_name: "transformers",
    cardData: { license: "mit", base_model: "example/xlm-base", datasets: "example/lang-id" },
    siblings: [
      { rfilename: "README.md", size: 300 }, { rfilename: "config.json", size: 200 },
      { rfilename: "sentencepiece.bpe.model", size: 5_000_000 }, { rfilename: "tokenizer.json", size: 9_000_000 },
      { rfilename: "model.safetensors", size: 1_100_000_000 }, { rfilename: "pytorch_model.bin", size: 1_100_000_000 },
    ],
    readme: "# Language Detector\nFine-tuned on example/lang-id.",
  });
  assert.equal(sLang, 0);
  assert.equal(rLang.status, "review");
  assert.deepEqual(codes(rLang, "explicitUseRestrictions"), []);
  assert.ok(codes(rLang, "missingFiles").includes("missing_license_file"));
  assert.ok(codes(rLang, "missingFiles").includes("missing_onnx_graph"));
  assert.ok(!codes(rLang, "missingFiles").includes("missing_safe_weights"));
  assert.ok(!codes(rLang, "missingFiles").includes("missing_tokenizer_files"));
  assert.ok(codes(rLang, "unresolvedEvidence").includes("large_preconversion_weights"));
  assert.ok(codes(rLang, "unclearTrainingTerms").includes("card_datasets"));

  // Case 4 (sentence splitter pattern): ONNX present, config.json present, missing LICENSE, missing tokenizer, undisclosed dataset.
  const [sSplit, rSplit] = runIntake({
    id: "example/split-1l", sha: "4".repeat(40), private: false, gated: false,
    pipeline_tag: "token-classification", library_name: "transformers",
    config: { architectures: ["SubwordXLMForTokenClassification"], model_type: "xlm-token" },
    cardData: { license: "mit" },
    siblings: [
      { rfilename: "README.md", size: 200 }, { rfilename: "config.json", size: 900 },
      { rfilename: "model.onnx", size: 399_000_000 }, { rfilename: "model.safetensors", size: 790_000_000 },
    ],
    readme: "# split-1l\nSentence segmentation model. See paper for details.",
  });
  assert.equal(sSplit, 0);
  assert.equal(rSplit.status, "review");
  assert.deepEqual(codes(rSplit, "explicitUseRestrictions"), []);
  assert.ok(codes(rSplit, "missingFiles").includes("missing_license_file"));
  assert.ok(codes(rSplit, "missingFiles").includes("missing_tokenizer_files"));
  assert.ok(codes(rSplit, "unclearTrainingTerms").includes("undisclosed_training_data"));
  assert.ok(codes(rSplit, "unresolvedEvidence").includes("large_graph_artifact"));

  // Case 5 (custom VAD license pattern): explicit use/deployment restrictions in LICENSE + missing NOTICES + undisclosed dataset.
  const customLicense = put("custom-LICENSE", [
    "Open Source License",
    "Licensed pursuant to the Apache License v2.0 (provided below), with the following additional conditions:",
    "1. You may not Deploy the software in a way that competes with Vendor's offerings, including without limitation enabling any third party to develop or deploy Applications.",
    "2. You may Deploy the software solely to create and enable deployment of your Application(s) solely for your benefit and the benefit of your direct End Users.",
    "3. Refer to the \"NOTICES\" file in the root directory for third-party BSD notices.",
  ].join("\n"));
  const vadMeta = {
    id: "example/vad-onnx", sha: "5".repeat(40), private: false, gated: false,
    pipeline_tag: "voice-activity-detection", library_name: "onnx-asr",
    cardData: { license: "other", license_name: "custom-vad-license", license_link: "LICENSE", base_model: "example/vad-upstream" },
    siblings: [
      { rfilename: "README.md", size: 300 }, { rfilename: "LICENSE", size: 500 },
      { rfilename: "config.json", size: 31 }, { rfilename: "model.onnx", size: 320_000 },
    ],
    readme: "# VAD ONNX\nProcesses 16 kHz audio in 16 ms steps.",
  };
  const [sVadNoLic, rVadNoLic] = runIntake(vadMeta);
  assert.equal(sVadNoLic, 0);
  assert.equal(rVadNoLic.status, "review");
  assert.equal(rVadNoLic.licenseChecked, false);
  assert.deepEqual(codes(rVadNoLic, "explicitUseRestrictions"), []);
  assert.ok(codes(rVadNoLic, "unresolvedEvidence").includes("license_file_unchecked"));
  assert.ok(codes(rVadNoLic, "unclearTrainingTerms").includes("undisclosed_training_data"));

  const [sVadLic, rVadLic] = runIntake(vadMeta, ["--license", customLicense]);
  assert.equal(sVadLic, 2);
  assert.equal(rVadLic.status, "blocked");
  assert.equal(rVadLic.licenseChecked, true);
  assert.ok(rVadLic.findings.explicitUseRestrictions.some(f => f.code === "license_use_restriction" && f.severity === "blocked"));
  assert.ok(codes(rVadLic, "missingFiles").includes("missing_referenced_notice"));
  assert.ok(codes(rVadLic, "unclearTrainingTerms").includes("undisclosed_training_data"));
  assert.ok(!codes(rVadLic, "missingFiles").includes("missing_tokenizer_files"));

  // Control: standard Apache-2.0 text with "additional or different license terms" must NOT falsely trigger license_use_restriction.
  const apacheLicense = put("apache-LICENSE", [
    "Apache License, Version 2.0",
    "You may add Your own copyright statement to Your modifications and may provide additional or different license terms for Your modifications.",
  ].join("\n"));
  const [sApache, rApache] = runIntake({
    id: "example/clean-vad", sha: "6".repeat(40), private: false, gated: false,
    pipeline_tag: "voice-activity-detection", cardData: { license: "apache-2.0" },
    siblings: [{ rfilename: "LICENSE", size: 200 }, { rfilename: "model.onnx", size: 320_000 }],
  }, ["--license", apacheLicense]);
  assert.equal(sApache, 0);
  assert.equal(rApache.status, "candidate");
  assert.deepEqual(codes(rApache, "explicitUseRestrictions"), []);

  // trial.mjs start forwards --license and review.mjs prints categorized sections without leaking preview links.
  const vadMetaPath = put("vad-start-meta.json", vadMeta);
  const startRes = run("start", "https://huggingface.co/example/vad-onnx", "Trim dead air",
    "--fixture", vadMetaPath, "--license", customLicense);
  assert.equal(startRes.status, 2);
  const savedIntake = join(dir, "intake.json");
  const reviewRes = spawnSync(process.execPath, [fileURLToPath(new URL("./review.mjs", import.meta.url)),
    savedIntake, "trim-dead-air"], { encoding: "utf8" });
  assert.equal(reviewRes.status, 0, reviewRes.stderr);
  assert.match(reviewRes.stdout, /Explicit use restrictions:/);
  assert.match(reviewRes.stdout, /Unresolved evidence:/);
  assert.match(reviewRes.stdout, /Missing files:/);
  assert.match(reviewRes.stdout, /Unclear training terms:/);
  assert.match(reviewRes.stdout, /No preview or export verified/);
  assert.doesNotMatch(reviewRes.stdout, /td_probe|founder review|export — pending/);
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
