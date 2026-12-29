import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { clearRights, fingerprint } from "../.agents/skills/new-tool/scripts/evidence.mjs";
import { REVIEW_SCRIPT, TRIAL_SCRIPT, setup, STD_SIBLINGS } from "./new-tool-intake-fixture.mjs";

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
      const fromBrief = run(scaffold, intake, "--brief", join(dir, "missing-brief.json"), ...options);
      assert.notEqual(fromBrief.status, 0);
      assert.match(fromBrief.stderr, /Rights hold/);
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
