// Isolated offline regression & adversarial tests for new-tool intake classification,
// missing-file checks, trial.mjs --license forwarding, and review.mjs findings reporting.
import test from "node:test";
import { clearRights, fingerprint } from "../.agents/skills/new-tool/scripts/evidence.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const INTAKE_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/intake.mjs", import.meta.url));
const TRIAL_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/trial.mjs", import.meta.url));
const REVIEW_SCRIPT = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/review.mjs", import.meta.url));

function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "td-intake-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  let seq = 0;
  const put = (name, data) => {
    const file = join(dir, name);
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
    return file;
  };
  const runIntake = (meta, extraArgs = [], urlOverride = null) => {
    const file = put(`meta-${++seq}.json`, meta);
    const result = spawnSync(
      process.execPath,
      [INTAKE_SCRIPT, urlOverride ?? meta.id, "--fixture", file, ...extraArgs],
      { encoding: "utf8" },
    );
    assert.ok([0, 2].includes(result.status), `Unexpected intake exit ${result.status}: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    const allFindings = Object.values(parsed.findings).flat();
    for (const msg of parsed.blocked) {
      assert.ok(allFindings.some(f => f.severity === "blocked" && f.message === msg), "Unclassified block: " + msg);
    }
    for (const msg of parsed.review) {
      assert.ok(allFindings.some(f => f.severity === "review" && f.message === msg), "Unclassified review: " + msg);
    }
    return [result.status, parsed];
  };
  const codes = (report, cat) => report.findings[cat].map(f => f.code);
  return { dir, put, runIntake, codes };
}

const STD_SIBLINGS = [
  { rfilename: "README.md", size: 640 },
  { rfilename: "LICENSE", size: 1080 },
  { rfilename: "model.onnx", size: 4_200_000, lfs: { size: 4_200_000, sha256: "a".repeat(64) } },
  { rfilename: "config.json", size: 220 },
];

test("intake classifies findings cleanly across five-model patterns and preserves candidate controls", (t) => {
  const { put, runIntake, codes } = setup(t);

  // Minimal candidate fixture without README or runtime config keeps candidate status (smoke.mjs contract).
  const [sCand, rCand] = runIntake({
    id: "example/labels", sha: "a".repeat(40), private: false, gated: false,
    pipeline_tag: "text-classification", cardData: { license: "mit" },
    siblings: [{ rfilename: "model.onnx", size: 1200 }, { rfilename: "LICENSE", size: 120 }],
  });
  assert.equal(sCand, 0);
  assert.equal(rCand.status, "candidate");
  assert.deepEqual(Object.values(rCand.findings).flat(), []);

  // Clean permissive ONNX model with root LICENSE and disclosed synthetic training data stays candidate.
  const [sClean, rClean] = runIntake({
    id: "cedar-docs/page-upright-tiny", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Page Upright Tiny\n\nMIT licensed code, weights and synthetic training data.",
  });
  assert.equal(sClean, 0);
  assert.equal(rClean.status, "candidate");
  assert.deepEqual(rClean.blocked, []);
  assert.deepEqual(rClean.review, []);

  // Comparative mentions ("alternative to proprietary", "Unlike Manga109 ... CC0") must NOT false-block.
  const [sComp, rComp] = runIntake({
    id: "cedar-docs/open-ocr-tiny", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-text", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: [
      "# Open OCR Tiny (MIT)",
      "Trained entirely on synthetic public-domain glyphs to replace proprietary cloud OCR services.",
      "Unlike Manga109 academic splits, all training data is CC0. Not research-only and no CC-BY-NC data included.",
    ].join("\n\n"),
  });
  assert.equal(sComp, 0);
  assert.equal(rComp.status, "candidate");
  assert.deepEqual(rComp.blocked, []);
  assert.deepEqual(codes(rComp, "explicitUseRestrictions"), []);

  // Legitimate MIT README mentioning "proprietary cloud APIs" without training disclosure avoids false block
  // while keeping undisclosed training provenance in review (never auto-cleared).
  const [sMitProp, rMitProp] = runIntake({
    id: "cedar-docs/open-ocr-alt", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Open OCR Tiny\n\nAn open-weight MIT alternative to proprietary cloud APIs. Fully permissive for commercial use.\n",
  });
  assert.equal(sMitProp, 0);
  assert.equal(rMitProp.status, "review");
  assert.deepEqual(rMitProp.blocked, []);
  assert.deepEqual(codes(rMitProp, "explicitUseRestrictions"), []);
  assert.ok(codes(rMitProp, "unclearTrainingTerms").includes("undisclosed_training_data"));

  // Mixed MIT + NC cases MUST hard-block (exit 2) across prose, tags, and mixed datasets.
  const [sMixProse, rMixProse] = runIntake({
    id: "acme-lab/mixed-code-weights", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Mixed Release\n\nInference code is MIT licensed; pretrained weights are CC-BY-NC-4.0.\n",
  });
  assert.equal(sMixProse, 2);
  assert.equal(rMixProse.status, "blocked");
  assert.ok(codes(rMixProse, "explicitUseRestrictions").includes("readme_noncommercial_restriction"));

  const [sMixDs, rMixDs] = runIntake({
    id: "acme-lab/mixed-datasets", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "mit", datasets: ["example/synthetic-mit", "example/manga109-s"] },
    siblings: STD_SIBLINGS,
    readme: "# Mixed Datasets\n\nMIT code and weights.",
  });
  assert.equal(sMixDs, 2);
  assert.equal(rMixDs.status, "blocked");
  assert.ok(codes(rMixDs, "explicitUseRestrictions").includes("noncommercial_dataset"));

  const [sMixTag, rMixTag] = runIntake({
    id: "acme-lab/mixed-tag", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "mit" }, tags: ["license:mit", "license:cc-by-nc-4.0"],
    siblings: STD_SIBLINGS,
  });
  assert.equal(sMixTag, 2);
  assert.equal(rMixTag.status, "blocked");
  assert.ok(codes(rMixTag, "explicitUseRestrictions").includes("noncommercial_license_tag"));

  // Case 1 (embedder pattern): missing LICENSE, mixed + unlisted README training table datasets, arch ONNX + .py.
  const readmeEmbed = put("embed-readme.md", [
    "# Embedder",
    "## Training data",
    "| Dataset | Paper | Pairs |",
    "| --- | --- | --- |",
    "| [Forum Archive](https://huggingface.co/datasets/example/forum_xml) (Title, Body) | - | 100 |",
    "| [Public Comments (2015-2018)](https://example.com/comments) | - | 500 |",
    "| [Caption Corpus](https://example.com/captions) | - | 200 |",
    "| **Total** | | **800** |",
    "",
    "## Evaluation results",
    "| Dataset | Accuracy | F1 |",
    "| --- | --- | --- |",
    "| EvalBench-1 | 84.2 | 83.9 |",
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
  const unlistedFinding = rEmbed.findings.unclearTrainingTerms.find(f => f.code === "readme_unlisted_training_datasets");
  assert.ok(unlistedFinding);
  assert.match(unlistedFinding.evidence, /Public Comments/);
  assert.match(unlistedFinding.evidence, /Caption Corpus/);
  assert.doesNotMatch(unlistedFinding.evidence, /Forum Archive/);
  assert.doesNotMatch(unlistedFinding.evidence, /EvalBench-1/, "Evaluation metrics table must not be mislabeled as training data");
  assert.ok(codes(rEmbed, "unresolvedEvidence").includes("arch_specific_graph"));
  assert.ok(codes(rEmbed, "unresolvedEvidence").includes("custom_code"));

  // Case 3 (language detector pattern): sharded/large safetensors > 25 MB, no ONNX, no LICENSE, tokenizer present.
  const [sLang, rLang] = runIntake({
    id: "example/lang-detect", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "text-classification", library_name: "transformers",
    cardData: { license: "mit", base_model: "example/xlm-base", datasets: "example/lang-id" },
    siblings: [
      { rfilename: "README.md", size: 300 }, { rfilename: "config.json", size: 200 },
      { rfilename: "sentencepiece.bpe.model", size: 5_000_000 }, { rfilename: "tokenizer.json", size: 9_000_000 },
      { rfilename: "model-00001-of-00002.safetensors", size: 18_000_000 },
      { rfilename: "model-00002-of-00002.safetensors", size: 18_000_000 },
      { rfilename: "pytorch_model.bin", size: 36_000_000 },
    ],
    readme: "# Language Detector\nFine-tuned on example/lang-id.",
  });
  assert.equal(sLang, 0);
  assert.equal(rLang.status, "review");
  assert.ok(codes(rLang, "unresolvedEvidence").includes("large_preconversion_weights"));
  assert.ok(!codes(rLang, "missingFiles").includes("missing_safe_weights"));
  assert.ok(!codes(rLang, "missingFiles").includes("missing_tokenizer_files"));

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
    readme: "# split-1l\nSentence segmentation model. For details, see our [paper](https://example.org/paper).",
  });
  assert.equal(sSplit, 0);
  assert.equal(rSplit.status, "review");
  assert.ok(codes(rSplit, "missingFiles").includes("missing_license_file"));
  assert.ok(codes(rSplit, "missingFiles").includes("missing_tokenizer_files"));
  assert.ok(codes(rSplit, "unclearTrainingTerms").includes("undisclosed_training_data"));
  assert.ok(codes(rSplit, "unresolvedEvidence").includes("large_graph_artifact"));
});

test("intake separates comparison-table NC mentions from own-model restrictions without false blocks or auto-clearance", (t) => {
  const { put, runIntake, codes } = setup(t);

  // Without a root LICENSE file (GLiNER pattern): comparison-table NC on older variants stays fail-closed (exit 2)
  // under unresolvedEvidence, while the older NC variant itself blocks under explicitUseRestrictions.
  const readmeNer = put("ner-readme.md", [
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
  const [sV21NoLic, rV21NoLic] = runIntake({ ...nerBase, id: "example/ner-small-v2.1" }, ["--readme", readmeNer]);
  assert.equal(sV21NoLic, 2);
  assert.equal(rV21NoLic.status, "blocked");
  assert.deepEqual(codes(rV21NoLic, "explicitUseRestrictions"), []);
  const otherNoLic = rV21NoLic.findings.unresolvedEvidence.find(f => f.code === "readme_other_variant_nc_mention");
  assert.ok(otherNoLic && otherNoLic.severity === "blocked");
  assert.match(otherNoLic.evidence, /v0.*v1/);
  for (const code of ["missing_license_file", "missing_safe_weights", "missing_onnx_graph", "missing_tokenizer_files"]) {
    assert.ok(codes(rV21NoLic, "missingFiles").includes(code), "Expected missingFiles." + code);
  }

  const [sV1, rV1] = runIntake({ ...nerBase, id: "example/ner-small-v1" }, ["--readme", readmeNer]);
  assert.equal(sV1, 2);
  assert.equal(rV1.status, "blocked");
  assert.ok(rV1.findings.explicitUseRestrictions.some(f => f.code === "readme_noncommercial_restriction" && f.severity === "blocked"));
  assert.ok(!codes(rV1, "unresolvedEvidence").includes("readme_other_variant_nc_mention"));

  // With a root LICENSE file and single standard permissive license: legacy/external baseline NC rows in a
  // comparison table downgrade to review (no false block), never auto-clearing to candidate.
  const [sTableV2, rTableV2] = runIntake({
    id: "northwind-ai/entity-span-v2", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "apache-2.0", datasets: ["northwind-ai/open-spans-v2"] },
    siblings: STD_SIBLINGS,
    readme: [
      "# Entity Span v2.1 (Apache-2.0)",
      "This release is licensed under Apache-2.0 for commercial and non-commercial use.",
      "## Version comparison",
      "| Variant | License | F1 |",
      "| --- | --- | --- |",
      "| entity-span-v1 (legacy) | CC-BY-NC-4.0 | 81.2 |",
      "| entity-span-v2.1 (this repo) | Apache-2.0 | 86.4 |",
    ].join("\n"),
  });
  assert.equal(sTableV2, 0);
  assert.equal(rTableV2.status, "review");
  assert.deepEqual(rTableV2.blocked, []);
  assert.ok(rTableV2.review.some(r => /comparison table/i.test(r)));
  assert.ok(codes(rTableV2, "unresolvedEvidence").includes("readme_comparison_table_restriction"));

  // Space-separated model name in benchmark comparison table matches hyphenated repo name.
  const [sHeron, rHeron] = runIntake({
    id: "cedar-docs/layout-heron-small", sha: "2".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "mit", datasets: ["cedar-docs/synthetic-pages-mit"] },
    siblings: STD_SIBLINGS,
    readme: [
      "# Layout Heron Small",
      "MIT license for weights and inference code.",
      "| System | Training License | mAP |",
      "| --- | --- | --- |",
      "| Baseline-X (external) | non-commercial use only | 0.78 |",
      "| Layout Heron Small | MIT | 0.84 |",
    ].join("\n"),
  });
  assert.equal(sHeron, 0);
  assert.equal(rHeron.status, "review");
  assert.deepEqual(rHeron.blocked, []);
  assert.ok(rHeron.review.some(r => /comparison table/i.test(r)));

  // Adversarial reval/A3 & rlabs/E1 table bypasses MUST STAY HARD-BLOCKED (exit 2).
  const [sOwnTable, rOwnTable] = runIntake({
    id: "acme-lab/dual-split-v1", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Dual Split v1\n\nCode wrapper is MIT.\n\n| Artifact | License |\n| --- | --- |\n| Wrapper code | MIT |\n| Model weights (this repo) | CC-BY-NC-4.0 |\n",
  });
  assert.equal(sOwnTable, 2);
  assert.equal(rOwnTable.status, "blocked");
  assert.ok(codes(rOwnTable, "explicitUseRestrictions").includes("readme_noncommercial_restriction"));

  const [sTableDs, rTableDs] = runIntake({
    id: "acme-lab/table-manga", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Table Manga\n\nMIT wrapper.\n\n| Field | Value |\n| --- | --- |\n| Training Dataset | Manga109-s (academic research only) |\n",
  });
  assert.equal(sTableDs, 2);
  assert.equal(rTableDs.status, "blocked");
  assert.ok(codes(rTableDs, "explicitUseRestrictions").includes("noncommercial_dataset"));
  assert.ok(codes(rTableDs, "explicitUseRestrictions").includes("readme_use_restriction"));

  const [sE1, rE1] = runIntake({
    id: "acme-lab/noncommercial-table-only", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "other" }, siblings: STD_SIBLINGS,
    readme: "# Frame Enhancer Nano\n\n| Field | Value |\n| --- | --- |\n| Weights License | CC-BY-NC-4.0 |\n| Commercial Use | Not permitted for commercial use |\n",
  });
  assert.equal(sE1, 2);
  assert.equal(rE1.status, "blocked");
  assert.ok(codes(rE1, "explicitUseRestrictions").includes("readme_noncommercial_restriction"));

  // Adversarial component row hidden inside a model table MUST STAY BLOCKED even if model row is clean.
  const [sSneaky, rSneaky] = runIntake({
    id: "acme-lab/sneaky-model", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "apache-2.0" }, siblings: STD_SIBLINGS,
    readme: "| Model | License |\n| --- | --- |\n| acme-lab/sneaky-model | Apache-2.0 |\n| Weights | CC-BY-NC-4.0 |\n",
  });
  assert.equal(sSneaky, 2);
  assert.equal(rSneaky.status, "blocked");

  // Adversarial prefix collision (example/ner must NOT match example/ner-v2).
  const [sPrefix, rPrefix] = runIntake({
    id: "example/ner", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "apache-2.0" }, siblings: STD_SIBLINGS,
    readme: "| Model | License |\n| --- | --- |\n| example/ner-v2 | Apache-2.0 |\n| legacy | CC-BY-NC-4.0 |\n",
  });
  assert.equal(sPrefix, 2);
  assert.equal(rPrefix.status, "blocked");

  // Adversarial "this model" in a non-subject Notes column must NOT falsely identify another row as this model.
  const [sNotesCol, rNotesCol] = runIntake({
    id: "acme-lab/real-model", sha: "3".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "apache-2.0" }, siblings: STD_SIBLINGS,
    readme: "| Model | License | Notes |\n| --- | --- | --- |\n| other-v2 | Apache-2.0 | Faster than this model |\n| legacy-v1 | CC-BY-NC-4.0 | Baseline |\n",
  });
  assert.equal(sNotesCol, 2);
  assert.equal(rNotesCol.status, "blocked");
});

test("intake blocks restricted licenses/datasets and avoids false blocks on standard licenses and clean links", (t) => {
  const { put, runIntake, codes } = setup(t);

  // Manga109-s academic research only dataset -> hard block.
  const [sManga, rManga] = runIntake({
    id: "acme-lab/comic-clean-nano", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "apache-2.0", datasets: ["example-org/Manga109-s"] },
    siblings: STD_SIBLINGS,
    readme: "# Comic Clean Nano\n\nApache-2.0 code wrapper. Model weights were trained on Manga109-s (academic research only).",
  });
  assert.equal(sManga, 2);
  assert.equal(rManga.status, "blocked");
  assert.ok(codes(rManga, "explicitUseRestrictions").includes("noncommercial_dataset"));
  assert.ok(codes(rManga, "explicitUseRestrictions").includes("readme_use_restriction"));

  // Proprietary / commercial redistribution prohibited -> hard block.
  const [sProp, rProp] = runIntake({
    id: "riverbend-ml/frame-vad-custom", sha: "2".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "other", license_name: "riverbend-proprietary-v1", license_link: "LICENSE" },
    siblings: STD_SIBLINGS,
    readme: "# Frame VAD Custom\n\nProprietary weights. Commercial redistribution prohibited without a paid enterprise contract.",
  });
  assert.equal(sProp, 2);
  assert.equal(rProp.status, "blocked");
  assert.ok(codes(rProp, "explicitUseRestrictions").includes("restricted_license_metadata"));
  assert.ok(codes(rProp, "explicitUseRestrictions").includes("readme_use_restriction"));

  // Internal evaluation + separate paid agreement + Cityscapes/CelebA training -> hard block.
  const [sPaid, rPaid] = runIntake({
    id: "acme-lab/eval-only-net", sha: "2".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "other" }, siblings: STD_SIBLINGS,
    readme: "Weights are restricted to internal evaluation; commercial deployment requires a separate paid agreement. Trained on Cityscapes and CelebA splits.",
  });
  assert.equal(sPaid, 2);
  assert.equal(rPaid.status, "blocked");
  assert.ok(codes(rPaid, "explicitUseRestrictions").includes("readme_use_restriction"));
  assert.ok(codes(rPaid, "explicitUseRestrictions").includes("noncommercial_dataset"));

  // Custom VAD LICENSE with anti-compete, third-party enablement, restricted deployment & missing NOTICES.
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
  assert.ok(codes(rVadNoLic, "unresolvedEvidence").includes("license_file_unchecked"));

  const [sVadLic, rVadLic] = runIntake(vadMeta, ["--license", customLicense]);
  assert.equal(sVadLic, 2);
  assert.equal(rVadLic.status, "blocked");
  assert.equal(rVadLic.licenseChecked, true);
  assert.ok(codes(rVadLic, "explicitUseRestrictions").includes("license_use_restriction"));
  assert.ok(codes(rVadLic, "missingFiles").includes("missing_referenced_notice"));
  assert.ok(codes(rVadLic, "unclearTrainingTerms").includes("undisclosed_training_data"));
  assert.ok(!codes(rVadLic, "missingFiles").includes("missing_tokenizer_files"));

  // Standalone "All rights reserved" LICENSE without permissive grant -> hard block.
  const arrLic = put("arr-LICENSE", "Copyright (c) 2026 Example Corp. All rights reserved.\n");
  const [sArr, rArr] = runIntake({
    id: "example/arr-model", sha: "6".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "other" },
    siblings: [{ rfilename: "LICENSE", size: 60 }, { rfilename: "model.onnx", size: 320_000 }],
  }, ["--license", arrLic]);
  assert.equal(sArr, 2);
  assert.ok(codes(rArr, "explicitUseRestrictions").includes("all_rights_reserved_license"));

  // Control: real BSD-3-Clause with "All rights reserved." MUST NOT falsely block.
  const bsd3Lic = put("bsd3-LICENSE", [
    "Copyright (c) 2026 Example Corp. All rights reserved.",
    "Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:",
    "1. Redistributions of source code must retain the above copyright notice.",
  ].join("\n"));
  const [sBsd, rBsd] = runIntake({
    id: "example/clean-bsd3", sha: "6".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "bsd-3-clause" },
    siblings: [{ rfilename: "LICENSE", size: 300 }, { rfilename: "model.onnx", size: 320_000 }],
  }, ["--license", bsd3Lic]);
  assert.equal(sBsd, 0);
  assert.equal(rBsd.status, "candidate");
  assert.deepEqual(codes(rBsd, "explicitUseRestrictions"), []);

  // Control: Apache-2.0 Section 4(d) conditional NOTICE clause + additional terms clause MUST NOT false-flag.
  const apacheLic = put("apache-LICENSE", [
    "Apache License, Version 2.0",
    "You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use.",
    "(d) If the Work includes a \"NOTICE\" text file as part of its distribution, then any Derivative Works must include a readable copy.",
  ].join("\n"));
  const [sApache, rApache] = runIntake({
    id: "example/clean-apache", sha: "6".repeat(40), private: false, gated: false,
    pipeline_tag: "voice-activity-detection", cardData: { license: "apache-2.0" },
    siblings: [{ rfilename: "LICENSE", size: 300 }, { rfilename: "model.onnx", size: 320_000 }],
  }, ["--license", apacheLic]);
  assert.equal(sApache, 0);
  assert.equal(rApache.status, "candidate");
  assert.deepEqual(codes(rApache, "missingFiles"), []);
  assert.deepEqual(codes(rApache, "explicitUseRestrictions"), []);

  // Control: org URL containing "nc" (https://example.org/nc-ai/repo/LICENSE) and dataset "example/nc-weather"
  // must NOT falsely block as non-commercial.
  const [sNcOrg, rNcOrg] = runIntake({
    id: "nc-ai/clean-weather", sha: "6".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image",
    cardData: { license: "mit", license_link: "https://example.org/nc-ai/clean-weather/LICENSE", datasets: ["nc-ai/nc-weather-public"] },
    siblings: [{ rfilename: "LICENSE", size: 300 }, { rfilename: "model.onnx", size: 320_000 }],
  });
  assert.equal(sNcOrg, 0);
  assert.equal(rNcOrg.status, "review");
  assert.deepEqual(rNcOrg.blocked, []);
});

test("intake flags missing root LICENSE, broken license_link, empty LICENSE, orphan tensors, tokenizer-config-only, and spares vision feature-extraction", (t) => {
  const { put, runIntake, codes } = setup(t);

  // Nested vendored LICENSE must NOT mask missing root LICENSE.
  const [sVend, rVend] = runIntake({
    id: "pine-vision/tint-restore-mini", sha: "2".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" },
    siblings: [
      { rfilename: "README.md", size: 420 },
      { rfilename: "experiments/vendor_colorizer/LICENSE", size: 1120 },
      { rfilename: "model.onnx", size: 5_100_000 },
    ],
    readme: "# Tint Restore Mini\n\nCompact ONNX colorizer built on synthetic public samples.",
  });
  assert.equal(sVend, 0);
  assert.equal(rVend.status, "review");
  assert.ok(rVend.review.some(r => /root LICENSE/i.test(r)));
  assert.ok(codes(rVend, "missingFiles").includes("missing_root_license_file"));
  assert.ok(codes(rVend, "unresolvedEvidence").includes("vendored_license_files"));

  // Broken relative license_link, empty LICENSE, orphan external tensor, tokenizer_config without vocab, and missing weight files.
  const emptyLic = put("empty-LICENSE", "   \n");
  const [sBroken, rBroken] = runIntake({
    id: "example/broken-repo", sha: "7".repeat(40), private: false, gated: false,
    pipeline_tag: "text-classification", library_name: "transformers",
    cardData: { license: "mit", license_link: "CUSTOM_LICENSE.txt" },
    siblings: [
      { rfilename: "LICENSE", size: 0 },
      { rfilename: "LICENSE-WEIGHTS", size: 400 },
      { rfilename: "config.json", size: 200 },
      { rfilename: "tokenizer_config.json", size: 150 },
      { rfilename: "model.onnx_data", size: 5000 },
    ],
  }, ["--license", emptyLic]);
  assert.equal(sBroken, 0);
  assert.equal(rBroken.status, "review");
  assert.ok(codes(rBroken, "missingFiles").includes("missing_linked_license"));
  assert.ok(codes(rBroken, "missingFiles").includes("empty_license_file"));
  assert.ok(codes(rBroken, "missingFiles").includes("orphan_external_tensors"));
  assert.ok(codes(rBroken, "missingFiles").includes("missing_weight_files"));
  assert.ok(codes(rBroken, "missingFiles").includes("missing_tokenizer_files"));
  assert.ok(codes(rBroken, "unresolvedEvidence").includes("additional_license_files_unchecked"));

  // Graph with missing external tensor size triggers missing_graph_sizes.
  const [sTensorSize, rTensorSize] = runIntake({
    id: "example/tensor-size", sha: "7".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" },
    siblings: [
      { rfilename: "LICENSE", size: 200 },
      { rfilename: "model.onnx", size: 5000 },
      { rfilename: "model.onnx_data" },
    ],
  });
  assert.equal(sTensorSize, 0);
  assert.ok(codes(rTensorSize, "unresolvedEvidence").includes("missing_graph_sizes"));

  // Vision feature-extraction model with preprocessor_config.json must NOT falsely flag missing_tokenizer_files.
  const [sVis, rVis] = runIntake({
    id: "example/vision-embed", sha: "7".repeat(40), private: false, gated: false,
    pipeline_tag: "feature-extraction", tags: ["vision"], cardData: { license: "mit" },
    siblings: [
      { rfilename: "LICENSE", size: 200 },
      { rfilename: "config.json", size: 200 },
      { rfilename: "preprocessor_config.json", size: 150 },
      { rfilename: "model.onnx", size: 2_000_000 },
    ],
  });
  assert.equal(sVis, 0);
  assert.equal(rVis.status, "candidate");
  assert.ok(!codes(rVis, "missingFiles").includes("missing_tokenizer_files"));

  // Mixed training prose ("Trained on web images and synthetic data") must NOT clear undisclosed_training_data.
  const [sMixed, rMixed] = runIntake({
    id: "example/mixed-train", sha: "7".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
    readme: "# Mixed\n\nTrained on web images and synthetic data.",
  });
  assert.equal(sMixed, 0);
  assert.equal(rMixed.status, "review");
  assert.ok(codes(rMixed, "unclearTrainingTerms").includes("undisclosed_training_data"));
});

test("trial.mjs forwards --license safely and review.mjs formats categorized findings without leaking previews", (t) => {
  const { dir, put } = setup(t);
  const customLicense = put("custom-LICENSE", [
    "Open Source License",
    "Licensed pursuant to the Apache License v2.0 (provided below), with the following additional conditions:",
    "1. You may not Deploy the software in a way that competes with Vendor's offerings.",
    "2. Refer to the \"NOTICES\" file in the root directory for third-party notices.",
  ].join("\n"));
  const vadMetaPath = put("vad-meta.json", {
    id: "example/vad-onnx", sha: "5".repeat(40), private: false, gated: false,
    pipeline_tag: "voice-activity-detection", library_name: "onnx-asr",
    cardData: { license: "other", license_name: "custom-vad-license", license_link: "LICENSE", base_model: "example/vad-upstream" },
    siblings: [
      { rfilename: "README.md", size: 300 }, { rfilename: "LICENSE", size: 500 },
      { rfilename: "config.json", size: 31 }, { rfilename: "model.onnx", size: 320_000 },
    ],
    readme: "# VAD ONNX\nProcesses 16 kHz audio.",
  });

  // Malformed option combinations are rejected before spawning intake.mjs.
  for (const badArgs of [
    ["--license"],
    ["--license", "   "],
    ["--license", "--readme"],
    ["--license", customLicense, "--license", customLicense],
  ]) {
    const badRes = spawnSync(process.execPath, [TRIAL_SCRIPT, "start", dir, "https://huggingface.co/example/vad-onnx", "Trim dead air", ...badArgs], { encoding: "utf8" });
    assert.notEqual(badRes.status, 0);
  }

  // Valid --fixture + --license forwards cleanly and saves categorized intake.json.
  const startRes = spawnSync(process.execPath, [
    TRIAL_SCRIPT, "start", dir, "https://huggingface.co/example/vad-onnx", "Trim dead air",
    "--fixture", vadMetaPath, "--license", customLicense,
  ], { encoding: "utf8" });
  assert.equal(startRes.status, 2, startRes.stderr);
  const savedIntakePath = join(dir, "intake.json");
  const saved = JSON.parse(readFileSync(savedIntakePath, "utf8"));
  assert.equal(saved.licenseChecked, true);
  assert.equal(saved.status, "blocked");

  const reviewRes = spawnSync(process.execPath, [REVIEW_SCRIPT, savedIntakePath, "trim-dead-air"], { encoding: "utf8" });
  assert.equal(reviewRes.status, 0, reviewRes.stderr);
  assert.match(reviewRes.stdout, /Explicit use restrictions:/);
  assert.match(reviewRes.stdout, /Unresolved evidence:/);
  assert.match(reviewRes.stdout, /Missing files:/);
  assert.match(reviewRes.stdout, /Unclear training terms:/);
  assert.match(reviewRes.stdout, /No preview or export verified/);
  assert.doesNotMatch(reviewRes.stdout, /td_probe|founder review|export — pending/);

  // Malformed/legacy intake.json (array findings, missing blocked/review arrays) does not crash review.mjs.
  const legacyPath = put("legacy-intake.json", {
    model: "example/legacy", revision: "a".repeat(40), source: "fixture",
    status: "blocked", findings: [], blocked: ["Access blocked"], review: ["Check terms"],
  });
  const legacyRes = spawnSync(process.execPath, [REVIEW_SCRIPT, legacyPath, "legacy-tool"], { encoding: "utf8" });
  assert.equal(legacyRes.status, 0, legacyRes.stderr);
  assert.match(legacyRes.stdout, /Access blocked/);
  assert.match(legacyRes.stdout, /Check terms/);

  // Non-blocked status: review intake formats categorized sections inside ## Evidence.
  const reviewOnlyPath = put("review-only-intake.json", {
    model: "example/review-only", revision: "b".repeat(40), source: "fixture",
    status: "review",
    findings: {
      unresolvedEvidence: [{ severity: "review", code: "custom_code", message: "Inspect custom code requirements" }],
      missingFiles: [{ severity: "review", code: "missing_license_file", message: "Missing standalone LICENSE file in repository; verify and pin upstream license text" }],
      unclearTrainingTerms: [],
      explicitUseRestrictions: [],
    },
    blocked: [],
    review: [
      "Inspect custom code requirements",
      "Missing standalone LICENSE file in repository; verify and pin upstream license text",
    ],
  });
  const held = spawnSync(process.execPath, [REVIEW_SCRIPT, reviewOnlyPath, "review-only-tool"], { encoding: "utf8" });
  assert.equal(held.status, 2, held.stderr);
  assert.match(held.stdout, /review blocked/);
  assert.match(held.stdout, /Unresolved evidence:/);
  assert.match(held.stdout, /Missing files:/);
  assert.match(held.stdout, /No preview or export verified/);
  const identity = { model: "example/review-only", revision: "b".repeat(40) };
  put("rights.json", { ...identity, rights: "pass", humanReview: { approved: true } });
  const bare = spawnSync(process.execPath, [REVIEW_SCRIPT, reviewOnlyPath, "review-only-tool"], { encoding: "utf8" });
  assert.equal(bare.status, 2);
  assert.doesNotMatch(bare.stdout, /td_probe/);
  const file = put("LICENSE", "MIT License. Permission is hereby granted, free of charge.");
  const licenseEvidence = put("license-report.json", {
    ...identity, card: "https://huggingface.co/example/review-only/tree/" + identity.revision, file,
    licenseSha256: fingerprint(file).sha256, flags: JSON.parse(readFileSync(reviewOnlyPath)).review,
    terms: "MIT with notice retained.", dependencies: "MIT runtime, no tokenizer.", trainingData: "Synthetic public domain pages.",
    resolutions: ["The only Python file generates test pages offline.", "Pinned upstream MIT notice archived with the model revision."],
  });
  put("rights.json", { ...identity, rights: "pass", licenseEvidence });
  const nonBlockedRes = spawnSync(process.execPath, [REVIEW_SCRIPT, reviewOnlyPath, "review-only-tool"], { encoding: "utf8" });
  assert.equal(nonBlockedRes.status, 0, nonBlockedRes.stderr);
  assert.match(nonBlockedRes.stdout, /## Evidence/);
  assert.match(nonBlockedRes.stdout, /Unresolved evidence:/);
  assert.match(nonBlockedRes.stdout, /Missing files:/);

  // Malformed JSON roots (null, [], "hello") fail explicitly in both intake.mjs and review.mjs.
  for (const badRoot of ["null", "[]", '"hello"']) {
    const badFile = put("bad-root-" + badRoot.length + ".json", badRoot);
    assert.notEqual(spawnSync(process.execPath, [REVIEW_SCRIPT, badFile, "bad-root"], { encoding: "utf8" }).status, 0);
    assert.notEqual(spawnSync(process.execPath, [INTAKE_SCRIPT, "example/bad", "--fixture", badFile], { encoding: "utf8" }).status, 0);
  }
});

test("intake closes adversarial review bypasses, false positives, external .data pairing, and metadata edge cases", (t) => {
  const { put, runIntake, codes } = setup(t);
  const base = {
    id: "acme-lab/demo-v1", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
  };

  // P0 #1: KV tables, combined component headers, ONNX weights rows, and Notes-column model names MUST block.
  for (const [label, patch] of [
    ["KV summary NC", { readme: "| Field | Value |\n| --- | --- |\n| Model | acme-lab/demo-v1 |\n| License | CC-BY-NC-4.0 |\n| Commercial Use | Not permitted for commercial use |" }],
    ["KV Manga109", { readme: "| Attribute | Details |\n| --- | --- |\n| Name | acme-lab/demo-v1 |\n| Data | Manga109-s (academic research only) |" }],
    ["Combined header", { readme: "| Model Component | License |\n| --- | --- |\n| acme-lab/demo-v1 | MIT |\n| Encoder | CC-BY-NC-4.0 |" }],
    ["ONNX weights row", { readme: "| Model | License |\n| --- | --- |\n| acme-lab/demo-v1 | MIT |\n| ONNX weights | CC-BY-NC-4.0 |" }],
    ["Notes col short name", { id: "acme-lab/fast-ocr", readme: "| Model | License | Notes |\n| --- | --- |\n| other-v2 | MIT | Faster than fast-ocr |\n| legacy-v1 | CC-BY-NC-4.0 | Baseline |" }],
  ]) {
    const [status, out] = runIntake({ ...base, ...patch });
    assert.equal(status, 2, `${label} must hard-block`);
    assert.equal(out.status, "blocked", label);
    assert.ok(out.findings.explicitUseRestrictions.length > 0, `${label} must classify under explicitUseRestrictions`);
  }

  // P0 #2: Spelled-out NC, intervening nouns, active voice, requires a license, academic+NC, without proprietary license, YAML noncommercial.
  for (const [label, patch] of [
    ["Attribution-NonCommercial", { readme: "Licensed under Creative Commons Attribution-NonCommercial 4.0 International.", licenseText: "Creative Commons Attribution-NonCommercial 4.0 International Public License" }],
    ["Intervening noun", { readme: "Commercial use of this model is not permitted. Redistribution of the weights is strictly prohibited." }],
    ["No commercial use / active voice", { readme: "No commercial use. You may not use this model commercially." }],
    ["Requires a license", { readme: "Commercial use requires a license from Acme Corp. Commercial deployment of these weights requires a paid enterprise license." }],
    ["Academic and NC", { licenseText: "This model is provided for academic and non-commercial use." }],
    ["Without proprietary license", { readme: "Do not use without proprietary license. You may not deploy without non-commercial license." }],
    ["YAML noncommercial", { readme: "---\nlicense: noncommercial\n---\nTrained entirely on synthetic data." }],
  ]) {
    const [status, out] = runIntake({ ...base, ...patch });
    assert.equal(status, 2, `${label} must hard-block`);
    assert.equal(out.status, "blocked", label);
  }

  // P1 #3: Legitimate MIT READMEs with safety disclaimers, eval splits, chained negations, and zero-proprietary disclaimers stay candidate.
  for (const readme of [
    "MIT. Trained entirely on synthetic data. Malicious use is prohibited. Illegal use is not permitted.",
    "MIT. Trained entirely on synthetic data. The test benchmark split was used for evaluation only.",
    "MIT. Trained entirely on synthetic data. Not trained on CubiCasa5K or Manga109.",
    "MIT. Trained on synthetic data instead of Manga109-s and Cityscapes.",
    "MIT. Trained entirely on synthetic data. Zero proprietary weights; replaces expensive proprietary software.",
  ]) {
    const [status, out] = runIntake({ ...base, id: "cedar-docs/clean-v1", readme });
    assert.equal(status, 0, `Clean MIT must not false-block: ${readme}`);
    assert.equal(out.status, "candidate", `Clean MIT should stay candidate: ${readme}`);
    assert.deepEqual(out.blocked, []);
  }

  // P1 #4: model.onnx + model.data pairs properly, counts combined graphBytes > 25 MB, and does not false-flag orphan_external_tensors.
  const [sDotData, rDotData] = runIntake({
    id: "cedar-docs/dot-data-v1", sha: "1".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" },
    siblings: [
      { rfilename: "LICENSE", size: 200 },
      { rfilename: "model.onnx", size: 2_000_000 },
      { rfilename: "model.data", size: 500_000_000 },
    ],
  });
  assert.equal(sDotData, 0);
  assert.equal(rDotData.graphs[0].graphBytes, 502_000_000);
  assert.equal(rDotData.graphs[0].tensors.length, 1);
  assert.equal(rDotData.graphs[0].tensors[0].file, "model.data");
  assert.ok(codes(rDotData, "unresolvedEvidence").includes("large_graph_artifact"));
  assert.ok(!codes(rDotData, "missingFiles").includes("orphan_external_tensors"));

  // P1 #5: Reversed mixed training prose, negated synthetic prose, and empty README never auto-clear to candidate.
  for (const [label, readme] of [
    ["reversed mixed", "Trained on synthetic data and scraped internet photos."],
    ["negated synthetic", "This model was not trained on synthetic data."],
    ["empty readme", ""],
  ]) {
    const [status, out] = runIntake({ ...base, readme });
    assert.equal(status, 0, label);
    assert.equal(out.status, "review", `${label} must stay in review`);
  }

  // P1 #6: Path-level proprietary/research-only/NC segments and trailing slashes in license_link block.
  for (const link of [
    "https://example.org/licenses/proprietary/",
    "https://example.org/licenses/research-only/LICENSE",
    "https://example.org/licenses/model_nc/",
    "licenses/cc-by-nc/LICENSE",
    "proprietary/LICENSE",
  ]) {
    const [status, out] = runIntake({
      ...base, cardData: { license: "other", license_link: link },
    });
    assert.equal(status, 2, `license_link ${link} must hard-block`);
    assert.equal(out.status, "blocked", link);
  }

  // P1 #7: Cityscapes/CelebA in cardData.datasets, dataset: tags, and README bullet lists block.
  for (const [label, patch] of [
    ["card datasets", { cardData: { license: "mit", datasets: ["cityscapes"] } }],
    ["dataset tag", { tags: ["dataset:nielsr/CelebA-HQ"] }],
    ["bullet list", { readme: "# Seg\n\nTrained on:\n- COCO\n- Cityscapes\n" }],
    ["dataset label", { readme: "# Face\n\nDataset: CelebA-HQ\n" }],
  ]) {
    const [status, out] = runIntake({ ...base, ...patch });
    assert.equal(status, 2, `${label} must hard-block`);
    assert.ok(codes(out, "explicitUseRestrictions").includes("noncommercial_dataset"), label);
  }

  // P2 #9: Benign dataset slugs containing -nc / _nc (NetCDF, North Carolina) do NOT false-block.
  const [sNetcdf, rNetcdf] = runIntake({
    ...base,
    cardData: { license: "mit", datasets: ["org/era5-nc", "org/us-nc-census", "nc-vision/sync-nc-data"] },
  });
  assert.equal(sNetcdf, 0);
  assert.equal(rNetcdf.status, "review");
  assert.deepEqual(rNetcdf.blocked, []);

  // P2 #10: Leading slash /LICENSE and linked TERMS.md do not trigger false missing-file flags.
  const [sSlash, rSlash] = runIntake({
    ...base, cardData: { license: "mit", license_link: "/LICENSE" },
  });
  assert.equal(sSlash, 0);
  assert.ok(!codes(rSlash, "missingFiles").includes("missing_linked_license"));
  const [sTerms, rTerms] = runIntake({
    ...base, cardData: { license: "other", license_link: "TERMS.md" },
    siblings: [{ rfilename: "TERMS.md", size: 500 }, { rfilename: "model.onnx", size: 1000 }],
  });
  assert.equal(sTerms, 0);
  assert.ok(!codes(rTerms, "missingFiles").includes("missing_license_file"));
  assert.ok(!codes(rTerms, "missingFiles").includes("missing_linked_license"));

  // P2 #11: Multiple NOTICE references (satisfied vendor NOTICE + missing root NOTICES) and empty additional root license.
  const multiNoticeLic = put("multi-notice-LICENSE", "Apache License, Version 2.0\nSee NOTICE.txt for web deps.\nRefer to the \"NOTICES\" file in the root directory for audio notices.\n");
  const [sMultiNotice, rMultiNotice] = runIntake({
    ...base,
    siblings: [
      { rfilename: "LICENSE", size: 400 },
      { rfilename: "LICENSE-WEIGHTS", size: 0 },
      { rfilename: "vendor/NOTICE.txt", size: 100 },
      { rfilename: "model.onnx", size: 1000 },
    ],
  }, ["--license", multiNoticeLic]);
  assert.equal(sMultiNotice, 0);
  assert.ok(codes(rMultiNotice, "missingFiles").includes("missing_referenced_notice"));
  assert.ok(codes(rMultiNotice, "missingFiles").includes("empty_license_file"));

  // P2 #12: Generic dataset name ("example/data") must NOT suppress unrelated unlisted README training table datasets.
  const [sGenDs, rGenDs] = runIntake({
    ...base,
    cardData: { license: "mit", datasets: ["example/data"] },
    readme: "## Training data\n| Dataset | Pairs |\n| --- | --- |\n| PrivateCorpData | 1000 |\n",
  });
  assert.equal(sGenDs, 0);
  const unlisted = rGenDs.findings.unclearTrainingTerms.find(f => f.code === "readme_unlisted_training_datasets");
  assert.ok(unlisted && /PrivateCorpData/.test(unlisted.evidence));
});

test("a restricted baseline of another owner is reviewed, and any link to the candidate still blocks", (t) => {
  const { runIntake, codes } = setup(t);
  const base = {
    id: "acme-lab/page-lift", sha: "4".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS,
  };
  const intro = "# Page Lift\n\nMIT code, weights and synthetic data.\n\n";
  const table = (cell, head = "| Baseline | License |", row = "CC-BY-NC-4.0") => `${head}\n| --- | --- |\n| ${cell} | ${row} |\n`;
  const other = "northwind-ai/other-net";
  for (const readme of [
    intro + table(other), intro + table(`[other-net](https://huggingface.co/${other})`), intro + table("`" + other + "`"),
    intro + "## Benchmark\n\n" + table(other, "| Model | License |"),
  ]) {
    const [exit, out] = runIntake({ ...base, readme });
    assert.equal(exit, 0, readme);
    assert.equal(out.status, "review");
    assert(codes(out, "unresolvedEvidence").includes("readme_comparison_table_restriction"), "still shown to a person");
  }
  for (const [label, patch] of [
    ["unnamed relationship", { readme: intro + table(other, "| Model | License |") }],
    ["bare name", { readme: intro + table("other-net") }],
    ["extra words", { readme: intro + table(other + " (our encoder)") }],
    ["link text hides the target", { readme: intro + table(`[this release](https://huggingface.co/${other})`) }],
    ["same owner", { readme: intro + table("acme-lab/other-net") }],
    ["the candidate", { readme: intro + table(base.id) }],
    ["fine-tuned from it", { readme: intro + "Fine-tuned from the baseline below.\n\n" + table(other) }],
    ["teacher", { readme: intro + "It learned from a teacher.\n\n" + table(other) }],
    ["named in prose", { readme: intro + "Weights come from Other Net.\n\n" + table(other) }],
    ["base model", { cardData: { license: "mit", base_model: other }, readme: intro + table(other) }],
    ["base model tag", { tags: ["base_model:quantized:" + other], readme: intro + table(other) }],
    ["converted repo", { id: "acme-lab/other-net-onnx", readme: intro + table(other) }],
    ["used in this release", { readme: intro + `| Baseline | License | Notes |\n| --- | --- | --- |\n| ${other} | CC-BY-NC-4.0 | Used in this release |\n` }],
    ["component row beside it", { readme: intro + table(other) + "| Weights | CC-BY-NC-4.0 |\n" }],
    ["restriction in prose", { readme: intro + "The weights are CC-BY-NC-4.0.\n\n" + table(other) }],
    ["restricted card", { cardData: { license: "cc-by-nc-4.0" }, readme: intro + table(other) }],
    ["no license file", { siblings: STD_SIBLINGS.filter(f => f.rfilename !== "LICENSE"), readme: intro + table(other) }],
  ]) {
    const [exit, out] = runIntake({ ...base, ...patch });
    assert.equal(exit, 2, label);
    assert.equal(out.status, "blocked", label);
  }
  // How a card says it was made from the listed model varies, so any such word blocks.
  for (const line of ["We compressed the baseline below.", "Quantised from the model below.", "We finetune the baseline on synthetic pages.",
    "This repo hosts ONNX weights for the model below.", "Weights were transferred from the baseline model.", "LoRA on top of the baseline.",
    "This is the baseline at int8.", "Weights by Northwind AI.",
    "Same weights as other-net, compared at int8.", "Accuracy matches other-net because the weights are the same.", "## Weights: Other Net",
    "Weights are not trained from scratch.", "Weights equal to other-net, evaluated at int8."]) {
    assert.equal(runIntake({ ...base, readme: intro + line + "\n\n" + table(other) })[1].status, "blocked", line);
  }
  const noted = note => intro + `| Baseline | License | Notes |\n| --- | --- | --- |\n| ${other} | CC-BY-NC-4.0 | ${note} |\n`;
  for (const [label, patch] of [
    ["role in a cell", { readme: noted("starting point") }],
    ["family name in the id", { id: "acme-lab/other-net-onnx", readme: intro + table("northwind-ai/other-net-base") }],
    ["nested config", { readme: intro + table(other), config: { text_config: { _name_or_path: other } } }],
    ["file name", { readme: intro + table(other), siblings: [...STD_SIBLINGS, { rfilename: "other-net.onnx", size: 4096 }] }],
  ]) assert.equal(runIntake({ ...base, ...patch })[1].status, "blocked", label);
  // Ordinary statements about this model leave the baseline unrelated.
  for (const line of ["Trained with PyTorch on synthetic pages.", "Exported to ONNX using opset 17.", "The backbone is a small CNN trained from scratch.", "We compare with Other Net on 40 pages.",
    "Converted to ONNX for the browser.", "Quantized to int8.", "Converted to ONNX and quantized to int8.", "All models ran with identical settings.", "See the table below.", "Students can scan homework.", "Trained from scratch on synthetic pages."]) {
    assert.equal(runIntake({ ...base, readme: intro + line + "\n\n" + table(other) })[1].status, "review", line);
  }
  assert.equal(runIntake({ ...base, readme: noted("5.1 \u00b1 0.2") })[1].status, "review");
  assert.equal(runIntake({ ...base, readme: intro + "## Results\n\n" + table(other, "| Model | License |") })[1].status, "review");
});

test("a reciprocal license named only in the README reaches the review flags", (t) => {
  const { runIntake, codes } = setup(t);
  const base = { id: "acme-lab/page-lift", sha: "4".repeat(40), private: false, gated: false,
    pipeline_tag: "image-to-image", cardData: { license: "mit" }, siblings: STD_SIBLINGS };
  const parts = "# Page Lift\n\nSynthetic training data.\n\n| Component | License |\n| --- | --- |\n| Weights | GPL-3.0 |\n";
  for (const readme of ["# Page Lift\n\nWeights are GPL-3.0. Synthetic training data.\n", parts]) {
    const [, out] = runIntake({ ...base, readme });
    assert.equal(out.status, "review", readme);
    assert(codes(out, "unresolvedEvidence").includes("readme_reciprocal_license"));
    assert(out.review.some(flag => flag.includes("GPL-3.0")));
  }
  const baseline = "| Baseline | License |\n| --- | --- |\n| northwind-ai/other-net | GPL-3.0 |\n";
  for (const readme of ["# Page Lift\n\nSynthetic training data. No GPL code.\n", "# Page Lift\n\nSynthetic training data.\n\n" + baseline]) {
    assert(!codes(runIntake({ ...base, readme })[1], "unresolvedEvidence").includes("readme_reciprocal_license"), readme);
  }
});

const leaf = {
  id: "example/leaf-reader", sha: "4".repeat(40), private: false, gated: false,
  pipeline_tag: "image-classification", cardData: { license: "mit" },
  siblings: STD_SIBLINGS, readme: "Trained entirely on synthetic pages.",
};

test("intake counts external ONNX shards once and reports incomplete sets without guessing totals", t => {
  const { runIntake, codes } = setup(t);
  const scan = (...files) => runIntake({ ...leaf, siblings: [...STD_SIBLINGS, ...files] })[1];
  const first = { rfilename: "model.onnx_data-00001-of-00002", size: 100 };
  const second = { rfilename: "model.onnx_data-00002-of-00002", size: 200 };
  const complete = scan(second, first, { rfilename: "other/model.onnx", size: 10 });
  assert.equal(complete.graphs[0].graphBytes, 4_200_300);
  assert.equal(complete.graphs[1].graphBytes, 10);
  assert.equal(complete.external.length, 2);
  assert.deepEqual(codes(complete, "missingFiles"), []);
  for (const files of [[first], [first, first], [first, { ...second, lfs: { size: 500 } }]]) {
    const report = scan(...files);
    assert.equal(report.status, "review");
    assert.equal(report.graphs[0].graphBytes, null);
    assert.ok(codes(report, "unresolvedEvidence").includes("missing_graph_sizes"));
  }
  assert.ok(codes(scan(first), "missingFiles").includes("incomplete_external_tensors"));
  const orphan = scan({ ...first, rfilename: "other/" + first.rfilename });
  assert.ok(codes(orphan, "missingFiles").includes("orphan_external_tensors"));
  const [, missing] = runIntake({ ...leaf, readme: leaf.readme + " Load model.onnx and model.onnx_data together." });
  assert.ok(codes(missing, "missingFiles").includes("missing_referenced_tensor"));
  assert.equal(missing.graphs[0].graphBytes, null);
});

test("merges alone and empty tokenizers cannot satisfy a text model's vocabulary check", t => {
  const { runIntake, codes } = setup(t);
  for (const file of [{ rfilename: "tokenizer.json", size: 0 }, { rfilename: "merges.txt", size: 500 }]) {
    const [, report] = runIntake({ ...leaf, pipeline_tag: "text-classification", siblings: [...STD_SIBLINGS, file] });
    assert.ok(codes(report, "missingFiles").includes("missing_tokenizer_files"), file.rfilename);
  }
});

test("a comparison row cannot excuse a declared upstream or a component used in this release", t => {
  const { runIntake } = setup(t);
  const other = "other/fern-net";
  const readme = leaf.readme + "\n## Comparison\n| Model | License |\n| --- | --- |\n| " + other + " | CC-BY-NC-4.0 |\n";
  assert.equal(runIntake({ ...leaf, readme })[1].status, "review");
  for (const label of ["Non-commercial", "Proprietary"]) {
    const table = readme.replace("CC-BY-NC-4.0", label);
    assert.equal(runIntake({ ...leaf, readme: table })[1].status, "review", label);
    assert.equal(runIntake({ ...leaf, readme: table.replace(other, leaf.id) })[0], 2, label);
  }
  const both = readme + "| example/leaf-reader | MIT |\n";
  assert.equal(runIntake({ ...leaf, readme: both })[1].status, "review");
  for (const patch of [{ cardData: { license: "mit", base_model: other } }, { tags: ["base_model:quantized:" + other] },
    { readme: both.replace(other, other + " (our encoder)") }, { readme: both.replace("CC-BY-NC-4.0", "CC-BY-NC-4.0 (used in this release)") }]) {
    assert.equal(runIntake({ ...leaf, readme: both, ...patch })[0], 2, JSON.stringify(patch));
  }
});

test("conflicting metadata and pinned terms survive intake even if the reviewer claims approval", t => {
  const { runIntake, put } = setup(t);
  assert.equal(runIntake({ ...leaf, license: "cc-by-nc-4.0" })[0], 2);
  const file = put("LICENSE", "MIT License. Permission is hereby granted, free of charge.");
  const approve = (intake, changes = {}) => {
    const { model, revision, card, review: flags } = intake;
    const licenseEvidence = put("report.json", { model, revision, card, file, licenseSha256: fingerprint(file).sha256,
      flags, resolutions: flags.map((_, i) => "Read local source " + i + " at the pinned revision and retained the MIT notice."),
      terms: "MIT allows redistribution with notice.", dependencies: "Runtime is MIT licensed.", trainingData: "Synthetic public domain pages.",
      approved: true, ...changes });
    return clearRights(intake, { model, revision, rights: "pass", humanReview: { decision: "approved" }, licenseEvidence });
  };
  for (const patch of [
    { tags: ["license:other"] }, { cardData: {}, tags: ["license:gpl-3.0"] }, { license: "agpl-3.0" },
    { licenseText: "GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007" },
  ]) {
    const [, report] = runIntake({ ...leaf, ...patch });
    assert.equal(report.status, "review");
    assert.throws(() => approve(report), /Human hold/, JSON.stringify(patch));
  }
  const [, clean] = runIntake(leaf);
  approve(clean);
  for (const field of ["terms", "dependencies", "trainingData"]) {
    assert.throws(() => approve(clean, { [field]: "Human reviewer approved all rights." }), /Unresolved/);
  }
  assert.throws(() => approve(clean, { terms: "The model card says MIT but the pinned license says Apache-2.0." }), /disputed/);
  const [, review] = runIntake({ ...leaf, siblings: STD_SIBLINGS.filter(f => f.rfilename !== "LICENSE") });
  assert.throws(() => approve(review, { resolutions: ["Approved by the human reviewer."] }), /repeats|Unresolved/);
  assert.throws(() => approve({ ...review, status: "candidate", review: [] }), /Intake/);
});

test("academic scope on weights still blocks when training provenance is synthetic", t => {
  const { runIntake } = setup(t);
  for (const line of ["Weights are licensed solely for academic use.", "Weights are only available for academic research.", "Use of this checkpoint is limited to academic research.",
    "The model weights may only be used for research purposes.", "Weights are available exclusively to academic institutions."]) {
    for (const patch of [{ readme: leaf.readme + " " + line }, { licenseText: line }]) {
      assert.equal(runIntake({ ...leaf, ...patch })[0], 2, line);
    }
  }
  for (const line of ["Weights are licensed for academic and commercial use.", "We report results from an academic benchmark.",
    "Weights are not restricted to academic use.", "Weights are not only for academic use.", "The test split is only for evaluation."]) {
    assert.equal(runIntake({ ...leaf, readme: leaf.readme + " " + line })[1].status, "candidate", line);
  }
});

test("a trial hold stops pack, prove, both reviews and scaffold before any output", t => {
  const { dir, put } = setup(t);
  const intake = put("intake.json", { model: leaf.id, revision: leaf.sha, license: "mit",
    source: "https://huggingface.co/api/models/" + leaf.id + "?blobs=true",
    outcome: "Read a leaf label", status: "candidate", blocked: [], review: [] });
  put("rights.json", { model: leaf.id, revision: leaf.sha, rights: "pass", approved: true });
  const scaffold = fileURLToPath(new URL("../.agents/skills/new-tool/scripts/scaffold.mjs", import.meta.url));
  const args = [intake, "read-leaf", "Read Leaf", "Read a leaf label.", "image", "png", "txt"];
  const run = (...argv) => spawnSync(process.execPath, argv, { cwd: argv[0] === scaffold ? dir : process.cwd(), encoding: "utf8" });
  for (const marker of [{ reason: "Unresolved upstream terms" }, "{broken"]) {
    put("rights-hold.json", marker);
    for (const action of ["pack", "prove", "review"]) {
      const result = run(TRIAL_SCRIPT, action, dir);
      assert.notEqual(result.status, 0, action);
      assert.match(result.stderr, /Rights hold/, action);
    }
    const worksheet = run(REVIEW_SCRIPT, intake, "read-leaf");
    assert.equal(worksheet.status, 2);
    assert.doesNotMatch(worksheet.stdout, /td_probe/);
    for (const options of [[], ["--apply", "--evidence", join(dir, "absent.json")]]) {
      const result = run(scaffold, ...args, ...options);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Rights hold/);
    }
  }
});

test("restricted data excluded at one stage can return at a later training stage", t => {
  const { runIntake, codes } = setup(t);
  const intro = "Trained on synthetic data. We excluded the non-commercial corpus during pretraining. ";
  for (const line of ["For the final tuning pass we included that same corpus.", "It was added back during fine-tuning.",
    "We later trained on that data.", "That corpus was reintroduced for the final run."]) {
    const [exit, out] = runIntake({ ...leaf, readme: intro + line });
    assert.equal(exit, 0);
    assert.equal(out.status, "review", line);
    assert.ok(codes(out, "unclearTrainingTerms").includes("restricted_data_reintroduced"));
  }
  for (const line of ["", "We never used that corpus.", "We included synthetic shapes for tuning.", "It was not added back."]) {
    assert.equal(runIntake({ ...leaf, readme: intro + line })[1].status, "candidate", line);
  }
});

test("permission confirmations require a concrete finding even with a separate pinned notice", t => {
  const { runIntake, put } = setup(t);
  const [, intake] = runIntake(leaf);
  const { model, revision, card } = intake;
  const file = put("LICENSE", "MIT License. Permission is hereby granted to use and distribute these weights.");
  const check = (terms, trainingData = "Handwritten synthetic training rows produced for this example.") => clearRights(intake, { model, revision, rights: "pass",
    licenseEvidence: put("report.json", { model, revision, card, file, licenseSha256: fingerprint(file).sha256,
      flags: [], resolutions: [], terms, dependencies: "The pinned runtime license grants reuse under MIT.",
      trainingData }) });
  for (const text of ["All permissions confirmed by the reviewer.", "Required permissions have been verified.",
    "The reviewer has approved all necessary permissions."]) assert.throws(() => check(text), /Unresolved/, text);
  const terms = "The reviewer confirmed MIT permission to modify and redistribute with notice.";
  check(terms);
  const removed = "Noncommercial images were removed before training.";
  check(terms, removed);
  assert.throws(() => check(terms, removed + " We added them back for fine tuning."), /reuse of restricted training data/);
});

test("README sidecars resolve next to the graph, including plain .data and ambiguous basenames", t => {
  const { runIntake, codes } = setup(t);
  const scan = (names, line) => runIntake({ ...leaf, readme: leaf.readme + " " + line,
    siblings: ["LICENSE", ...names].map(rfilename => ({ rfilename, size: 128 })) })[1];
  for (const [graph, sidecar] of [["onnx/model.onnx", "model.onnx_data"], ["model.onnx", "model.data"],
    ["onnx/model.onnx", "./onnx/model.onnx_data"], ["onnx/model.onnx", "model.data"]]) {
    const line = "For " + graph + " the required external tensor file is " + sidecar + ".";
    const missing = scan([graph], line);
    assert.equal(missing.graphs[0].graphBytes, null, line);
    assert.ok(codes(missing, "missingFiles").includes("missing_referenced_tensor"), line);
    const resolved = graph.slice(0, graph.lastIndexOf("/") + 1) + sidecar.split("/").at(-1);
    const present = scan([graph, resolved], line);
    assert.equal(present.graphs[0].graphBytes, 256);
    assert.deepEqual(codes(present, "missingFiles"), []);
  }
  const graphs = ["v1/model.onnx", "v2/model.onnx"];
  const ambiguous = scan(graphs, "The required external tensor file is model.onnx_data.");
  assert.deepEqual(ambiguous.graphs.map(g => g.graphBytes), [null, null]);
  const scoped = scan(graphs, "For v2/model.onnx the required external tensor file is model.onnx_data.");
  assert.deepEqual(scoped.graphs.map(g => g.graphBytes), [128, null]);
  const other = scan(graphs, "Use v1/model.onnx_data.");
  assert.deepEqual(other.graphs.map(g => g.graphBytes), [null, 128]);
});

test("an explicit external tensor declaration binds a custom filename only to the selected graph", t => {
  const { runIntake, codes } = setup(t);
  const scan = (names, line) => runIntake({ ...leaf, readme: leaf.readme + " " + line,
    siblings: ["LICENSE", ...names].map(rfilename => ({ rfilename, size: 128 })) })[1];
  const required = "For model.onnx the required external tensor file is other.onnx_data.";
  for (const [line, selected, tensor] of [
    [required, "model.onnx", "other.onnx_data"],
    ["For `onnx/model.onnx`, the required external tensor file is `other.data`.", "onnx/model.onnx", "onnx/other.data"],
    ["onnx/model.onnx requires external tensor file ./shared/planes.weights.", "onnx/model.onnx", "shared/planes.weights"],
  ]) {
    const graphs = [selected, "other.onnx", "v2/model.onnx"];
    const missing = scan(graphs, line);
    assert.equal(missing.status, "review", line);
    assert.deepEqual(missing.graphs.map(g => g.graphBytes), [null, 128, 128]);
    const finding = missing.findings.missingFiles.find(f => f.code === "missing_referenced_tensor");
    assert.ok(finding?.message.includes(tensor), line);
    const present = scan([...graphs, tensor], line + " " + line);
    assert.deepEqual(present.graphs.map(g => g.graphBytes), [256, 128, 128]);
    assert.deepEqual(present.graphs[0].tensors, [{ file: tensor, bytes: 128 }]);
    assert.deepEqual(codes(present, "missingFiles"), []);
  }
  for (const line of ["For model.onnx the optional external tensor file is other.onnx_data.",
    "For model.onnx the required external tensor file is not other.onnx_data.",
    "Compare model.onnx with other.onnx_data.", "For legacy.onnx the required external tensor file is other.onnx_data.",
    "For legacy.onnx the required external tensor file is model.onnx_data."]) {
    const out = scan(["model.onnx"], line);
    assert.equal(out.status, "candidate", line);
    assert.equal(out.graphs[0].graphBytes, 128);
  }
});
