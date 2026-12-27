import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { duplicates, modelCoverage, scenarios, summary, totals } from "../scripts/model-coverage.mjs";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { REFRAME_TOTAL_BYTES } from "../src/tools/reframe-video/assets.js";
import { fluxCompact } from "../src/tools/flux-compact.js";

const report = modelCoverage();
const path = id => report.paths.find(row => row.id === id);

test("each model pin has a consumer and CLI copies match", () => {
  assert.deepEqual(report.issues, []);
  const mapped = new Set(report.paths.flatMap(row => [...row.requiredIds, ...row.optionalIds]));
  assert.deepEqual(mapped, new Set(report.files.map(f => f.id)));
  assert.equal(report.manifests.filter(m => m.copy).length, 8);
  assert.match(summary(report), /0 issues/);
});

test("a new unclaimed pin and a missing worker dependency cannot pass coverage", () => {
  const issues = [];
  const rows = structuredClone(report.files);
  const wheel = rows.find(f => f.name.endsWith(".whl"));
  rows.push({ ...wheel, id: "extra", name: "extra.bin", origin: "https://example.com/extra.bin" });
  scenarios(rows, issues);
  assert.deepEqual(issues, ["Unmapped pin: extra"]);
  assert.throws(() => scenarios(rows.filter(f => f !== wheel), []), /Expected one runtime pin/);
});

test("wire bytes follow enabled delivery, including original-only JS and Phonon", () => {
  const cpu = path("web/kokoro/cpu");
  assert.ok(cpu.transfer.bytes < cpu.lossless.bytes && cpu.lossless.bytes < cpu.raw.bytes);
  assert.equal(cpu.optional.files, 7);
  assert.equal(path("js/kokoro").transfer.bytes, null);
  assert.equal(path("js/kokoro").transfer.knownBytes, path("cli/speak").lossless.bytes);
  const phonon = report.files.find(f => f.key === "phonon" && f.compact);
  assert.equal(phonon.preferredBytes, phonon.bytes);
  assert.equal(path("web/phonon").transfer.unknown.length, 1);
  assert.equal(path("web/kitten").transfer.bytes, null);
  assert.equal(path("cli/clean-audio/bundled").transfer.bytes, 0);
  assert.ok(path("web/clean-audio").transfer.bytes > 0);
  const direct = report.files.filter(f => !f.mirrored && f.gzip);
  assert.ok(direct.length > 0);
  for (const file of direct) assert.equal(file.preferredBytes, file.bytes);
});

test("one wheel, conditional video checks and CLI preparation have separate budgets", () => {
  const edit = path("web/edit-video"), captions = path("web/add-captions");
  const wheel = report.files.find(f => f.name.endsWith(".whl"));
  assert.equal(wheel.aliases.length, 2);
  assert.equal(edit.transfer.files, new Set(VIDEO_ASSETS.filter(f => !f.optional).map(f => f.url)).size);
  assert.equal(captions.optional.files, 2);
  assert.equal(captions.optional.bytes, 6007);
  for (const tool of ["edit-video", "add-captions"]) {
    const web = path("web/" + tool);
    assert.equal(web.transfer.bytes + web.optional.bytes, path("cli/prepare/" + tool).transfer.bytes);
  }
  assert.ok(captions.requiredIds.every(id => edit.requiredIds.includes(id)));
  const reframe = path("web/reframe-video");
  assert.equal(reframe.transfer.bytes + reframe.optional.bytes, path("cli/prepare/reframe-video").transfer.bytes);
  assert.equal(path("cli/prepare/reframe-video").raw.bytes, REFRAME_TOTAL_BYTES);
  assert.equal(path("cli/reframe-video/fit").transfer.bytes, 0);
  const all = path("cli/prepare/all");
  assert.equal(all.requiredIds.filter(id => id.endsWith("silero_vad.onnx")).length, 1);
  assert.ok(!all.requiredIds.some(id => id.includes("IS-Net")));
  assert.ok(path("cli/cutout").optional.bytes > 0);
});

test("hash duplication differs from URL reuse and contradictory pins are rejected", () => {
  const issues = [];
  const file = { id: "a", origin: "a", sha256: "a".repeat(64), bytes: 32 };
  const copy = { ...file, id: "b", origin: "b" };
  assert.equal(totals([file, file, copy], "bytes").bytes, 64);
  assert.deepEqual(duplicates([file, copy], issues)[0].ids, ["a", "b"]);
  assert.deepEqual(issues, []);
  duplicates([file, { ...copy, bytes: 31 }, { ...file, sha256: "c".repeat(64) }], issues);
  assert.equal(issues.length, 2);
  assert.ok(report.repeated.some(group => group.ids.every(id => id.endsWith("silero_vad.onnx"))));
});

test("the preview accounts for every raw byte and separates reference-only tensors", () => {
  const { preview } = report;
  for (const shard of preview.shards)
    assert.equal(shard.generation + shard.referenceOnly + shard.outsideSchedule + shard.metadata, shard.bytes);
  assert.equal(preview.outsideBytes, 1816759816);
  assert.ok(preview.outside.includes("model.layers.27.input_layernorm.weight"));
  assert.ok(!preview.outside.includes("model.layers.26.input_layernorm.weight"));
  assert.equal(path("preview/flux/raw").transfer.bytes, 15975635268);
  for (const variant of preview.variants) {
    assert.equal(Object.values(variant.files).reduce((a, b) => a + b), fluxCompact[variant.id].bytes);
    assert.equal(variant.withReference - variant.bytes, preview.referenceOnlyBytes);
  }
});

test("the optional lab check rejects a substituted index before accepting its file list", t => {
  const dir = mkdtempSync(join(tmpdir(), "td-coverage-"));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const folder = join(dir, "q8-next/q4pack/artifacts");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "manifest.json"), "{}");
  assert.throws(() => modelCoverage({ fluxRuns: dir }), /Wrong manifest for q4/);
});
