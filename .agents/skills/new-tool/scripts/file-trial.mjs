// Apply a file brief only against the exact reviewed trial. Reopen every
// evidence file and every weight, including sidecars, even on --resume.
import assert from "node:assert/strict";
import { extname, join, resolve } from "node:path";
import { hashFile } from "../../../../scripts/add-model.mjs";
import { fileBrief, matchBrief } from "./brief.mjs";
import { exportExtension, fingerprint } from "./evidence.mjs";
import { readOrigins } from "./origins.mjs";
import { assertNoRightsHold } from "./rights-hold.mjs";
import { qualifiedTrial } from "./trial.mjs";

export async function fileTrial(directory, data, manifest = join(directory, "origins.json")) {
  assert(!Object.hasOwn(data, "metadata"), "Use the trial intake and revision instead of inline metadata");
  const file = fileBrief(data, { requireReview: true });
  const path = name => join(resolve(directory), name);
  for (const source of [path("intake.json"), path("rights.json"), path("baseline.json"), path("checks.json"), manifest])
    assertNoRightsHold(source);
  const { intake, rights, run, checks, basis, baseline, license } = qualifiedTrial(directory);
  matchBrief(data, intake);
  assert(!intake.private && !intake.gated && !intake.disabled, "Expected a public model");
  const sourceRevision = intake.source.match(/\/revision\/([a-f0-9]{40})\?/i)?.[1];
  assert(!sourceRevision || sourceRevision === intake.revision, "Source names a different revision");
  assert.equal(checks.id, file.id, "CPU evidence is for another tool");
  assert.equal(data.outcome, intake.outcome, "The brief must preserve the reviewed outcome");
  // Check both the declared and real paths. Frozen fingerprints alone lose
  // the parent of a link, which may carry its own stop marker.
  for (const source of [license.file, rights.licenseEvidence, checks.cpuEvidence, checks.outputEvidence,
    checks.qualityEvidence, checks.modelOff]) assertNoRightsHold(source);
  assert.equal(new Set(rights.cases.map(c => fingerprint(c.input).sha256)).size, 2, "Use two different test inputs");
  for (const c of rights.cases) {
    for (const source of [c.input, c.expected, c.modelOff, c.companion]) if (source) assertNoRightsHold(source);
    assert(file.input === "*" || file.input.split(",").includes(extname(c.input).slice(1).toLowerCase()),
      "Input format must match both frozen cases");
    assert.equal("." + file.output, exportExtension(c), "Output format must match the frozen scorer or reference");
  }
  assert.equal(extname(checks.outputEvidence), "." + file.output, "CPU export format mismatch");
  const origins = readOrigins(manifest);
  const pending = new Map(rights.pins.map((pin, index) => [pin.name, { ...pin, packed: baseline.packing[index] }]));
  assert.equal(pending.size, rights.pins.length, "Duplicate trial pin");
  for (const [key, pin] of Object.entries(origins.pins)) {
    assert(!pin.mirror, "A local trial cannot enable a mirror");
    assert.equal(pin.repo ?? "onnx-community/" + key, intake.model, "Wrong model in manifest");
    assert.equal(pin.revision, intake.revision, "Wrong revision in manifest");
    for (const [name, asset] of Object.entries(pin.files)) {
      assert(!asset.compact, "Compact files require separate evidence");
      const local = pending.get(name);
      assert(local && local.sha256 === asset.sha256, "Unreviewed or mismatched asset: " + name);
      assertNoRightsHold(local.file);
      const { bytes, parts, sha256 } = asset;
      const upstream = intake.graphs.flatMap(g => [g, ...(g.tensors ?? [])]).find(item => item.file === name);
      if (upstream?.bytes != null) assert.equal(bytes, upstream.bytes, "Asset size differs from metadata: " + name);
      if (asset.gzip) assert.equal(asset.gzip, local.packed.packed, "Unverified gzip size: " + name);
      assert.deepEqual(await hashFile(local.file), { bytes, parts, sha256 }, "Invalid file or part hashes: " + name);
      assert.equal(local.packed.bytes, bytes, "Packed size mismatch");
      pending.delete(name);
    }
  }
  assert(!pending.size, "Missing pin in manifest: " + [...pending.keys()].join(", "));
  const graph = rights.pins.find(p => p.sha256 === run.modelSha256 && p.file === run.modelFile);
  assert(graph && intake.graphs?.some(item => item.file === graph.name), "CPU file must be a reviewed graph");
  return { intake, run, origins, basis: [...basis, fingerprint(path("baseline.json")), fingerprint(resolve(manifest))] };
}
