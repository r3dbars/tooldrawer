import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openSync, readSync, closeSync, readFileSync, statSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";

export function fingerprint(path) {
  assert(isAbsolute(path), "Use absolute evidence paths");
  const stat = statSync(path, { bigint: true });
  assert(stat.isFile() && stat.size > 0n, "Missing or empty evidence");
  return { path: realpathSync(path), key: stat.dev + "-" + stat.ino, bytes: Number(stat.size),
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex") };
}

function report(path, intake) {
  const file = fingerprint(path);
  const data = JSON.parse(readFileSync(file.path, "utf8"));
  assert(data.model === intake.model && data.revision === intake.revision, "Evidence identity mismatch");
  return data;
}

export function clearRights(intake, rights) {
  assert(["candidate", "review"].includes(intake.status) && !intake.blocked.length && Array.isArray(intake.review));
  assert(rights.model === intake.model && rights.revision === intake.revision && rights.rights === "pass");
  const license = report(rights.licenseEvidence, intake);
  assert.equal(license.card, "https://huggingface.co/" + intake.model + "/tree/" + intake.revision);
  const licenseFile = fingerprint(license.file);
  assert.notEqual(licenseFile.key, fingerprint(rights.licenseEvidence).key, "License text must be separate from license report");
  assert(licenseFile.bytes >= 20 && readFileSync(licenseFile.path, "utf8").trim().length >= 16, "Missing or empty pinned license text");
  assert.equal(license.licenseSha256, licenseFile.sha256);
  assert.deepEqual(license.flags, intake.review, "Review flags changed");
  assert(Array.isArray(license.resolutions) && license.resolutions.length === intake.review.length);
  assert(intake.status !== "review" || intake.review.length, "Unresolved review");
  const fields = [license.terms, license.dependencies, license.trainingData, ...license.resolutions];
  for (const text of fields)
    assert(typeof text === "string" && text.trim().length >= 12 && !/\b(pending|unknown|todo|unresolved)\b|more\s+information\s+needed/i.test(text), "Unresolved review or training data");
  return license;
}

function weightDigest(path) {
  assert(isAbsolute(path) && statSync(path).isFile() && statSync(path).size > 0);
  const fd = openSync(path, "r");
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

export function frozenFiles(intakePath, rightsPath, rights, license) {
  return [intakePath, rightsPath, rights.licenseEvidence, license.file,
    ...rights.cases.flatMap(c => [c.input, c.expected, ...(c.scorer !== undefined ? [c.modelOff] : []),
      ...(c.companion ? [c.companion] : [])])].map(fingerprint);
}

export function qualify(intake, checks, id) {
  clearRights(intake, checks);
  assert(checks.id === id && checks.cpu === "pass");
  const run = report(checks.cpuEvidence, intake);
  assert(run.backend === "cpu" && run.id === id && Number.isFinite(run.elapsedMs) && run.elapsedMs > 0);
  assert(/^[a-f0-9]{64}$/.test(run.modelSha256) && run.licenseSha256 === fingerprint(checks.licenseEvidence).sha256);
  assert.equal(weightDigest(run.modelFile), run.modelSha256, "Loaded weight digest mismatch");
  const input = fingerprint(run.input), output = fingerprint(checks.outputEvidence);
  assert.equal(input.sha256, run.inputSha256);
  assert.equal(output.sha256, run.outputSha256);
  assert.notEqual(input.sha256, output.sha256, "Use a transformative CPU example");
  assert(![checks.licenseEvidence, checks.cpuEvidence, checks.qualityEvidence].map(fingerprint).some(f => f.key === output.key));
  if (checks.scorer !== undefined) {
    imageScore({ ...run, scorer: checks.scorer, modelOff: checks.modelOff }, checks.outputEvidence);
  } else contrast(run.expected, checks.outputEvidence, checks.modelOff);
  return run;
}

export function contrast(expected, cpu, disabled) {
  const [reference, enabled, off] = [expected, cpu, disabled].map(fingerprint);
  assert.notEqual(reference.key, enabled.key, "Independent hard reference required");
  assert.equal(enabled.sha256, reference.sha256, "Hard CPU result missed reference");
  assert.notEqual(off.sha256, enabled.sha256, "Model-off result also passes");
}

export function imageScore({ scorer, input, expected, modelOff }, ...outputs) {
  const files = [expected, input, modelOff, ...outputs].map(fingerprint);
  assert.equal(new Set(files.map(f => f.key)).size, files.length, "Reused image evidence");
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./image-score.mjs", import.meta.url)),
    scorer, ...files.map(f => f.path)], { encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || "Scoring failed");
  return JSON.parse(result.stdout);
}
