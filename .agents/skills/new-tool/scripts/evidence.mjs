import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { openSync, readSync, closeSync, readFileSync, statSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isAbsolute } from "node:path";
import { findAdmittedRestrictions, findCopyleft, repeatsFlag, resolutionKey } from "./rights-text.mjs";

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
  const keys = new Set();
  for (const [i, text] of license.resolutions.entries()) {
    assert(!intake.review.some(flag => repeatsFlag(flag, text)), `Resolution ${i + 1} repeats its flag. Record what you found and where`);
    const key = resolutionKey(text);
    assert(!keys.has(key), `Resolution ${i + 1} copies another resolution. Record one finding per flag`);
    keys.add(key);
  }
  for (const [name, text] of [["terms", license.terms], ["dependencies", license.dependencies],
    ["trainingData", license.trainingData], ...license.resolutions.map((text, i) => [`resolution ${i + 1}`, text])]) {
    const [hit] = findAdmittedRestrictions(text, { trainingData: name === "trainingData" });
    assert(!hit, hit && `Rights cannot pass: ${name} records ${hit.label} ("${hit.text}")`);
  }
  const [copyleft] = [license.terms, license.dependencies].flatMap(findCopyleft);
  if (copyleft) {
    const review = license.copyleftReview;
    assert(review?.decision === "approved" && [review.reviewer, review.basis].every(text => typeof text === "string" && text.trim())
      && review.basis.trim().length >= 40 && !/\b(pending|unknown|todo|unresolved)\b/i.test(review.reviewer + " " + review.basis),
    `Needs human review: ${copyleft.license} ("${copyleft.text}"). A person must check distribution compatibility and record copyleftReview`);
  }
  return license;
}

export function weightDigest(path) {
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
  const license = clearRights(intake, checks);
  assert(checks.id === id && checks.cpu === "pass");
  const run = report(checks.cpuEvidence, intake);
  assert(run.backend === "cpu" && run.id === id && Number.isFinite(run.elapsedMs) && run.elapsedMs > 0);
  assert(/^[a-f0-9]{64}$/.test(run.modelSha256) && run.licenseSha256 === fingerprint(checks.licenseEvidence).sha256);
  assert.equal(weightDigest(run.modelFile), run.modelSha256, "Loaded weight digest mismatch");
  const input = fingerprint(run.input), output = fingerprint(checks.outputEvidence);
  assert.equal(input.sha256, run.inputSha256);
  assert.equal(output.sha256, run.outputSha256);
  assert.notEqual(input.sha256, output.sha256, "Use a transformative CPU example");
  const reports = [license.file, checks.licenseEvidence, checks.cpuEvidence].map(fingerprint);
  const baseline = fingerprint(checks.modelOff);
  const artifacts = [...reports, input, output, baseline];
  const quality = fingerprint(checks.qualityEvidence);
  const notes = readFileSync(quality.path);
  assert(isUtf8(notes) && !notes.includes(0) && !/^(?:todo|pending|unknown|n\/a|pass)?$/i.test(notes.toString().trim()) &&
    !artifacts.some(f => f.sha256 === quality.sha256) && quality.sha256 !== run.modelSha256,
    "Provide separate quality notes");
  for (const file of [input, output, baseline]) {
    assert(!reports.some(f => f.sha256 === file.sha256) && file.sha256 !== run.modelSha256, "Copied CPU evidence");
  }
  assert.notEqual(input.key, baseline.key, "Save the model-off run separately");
  if (checks.scorer !== undefined) {
    imageScore({ ...run, scorer: checks.scorer, modelOff: checks.modelOff }, checks.outputEvidence);
  } else {
    assert.notEqual(contentKey(input), contentKey(output), "Pass-through CPU example");
    contrast(run.expected, checks.outputEvidence, checks.modelOff);
  }
  return run;
}

// Keep byte-exact matching for the reference. Ignore cosmetic text changes
// only when deciding whether a control or a second case really differs.
export function contentKey(file) {
  const bytes = readFileSync(file.path);
  const json = /\.json$/i.test(file.path);
  if (!isUtf8(bytes)) {
    assert(!json, "Invalid JSON evidence");
    return file.sha256;
  }
  let text = bytes.toString().replace(/\r\n?/g, "\n").trim();
  assert(/[^\s\p{Cc}\p{Cf}]/u.test(text), "Missing or empty evidence");
  if (json) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { assert.fail("Invalid JSON evidence"); }
    text = JSON.stringify(parsed, (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  } else if (text.includes("\0")) return file.sha256;
  return createHash("sha256").update(text).digest("hex");
}

export function contrast(expected, cpu, disabled) {
  const [reference, enabled, off] = [expected, cpu, disabled].map(fingerprint);
  assert.notEqual(reference.key, enabled.key, "Independent hard reference required");
  assert.equal(enabled.sha256, reference.sha256, "Hard CPU result missed reference");
  assert.notEqual(contentKey(off), contentKey(reference), "Model-off result also passes");
}

export function imageScore({ scorer, input, expected, modelOff }, ...outputs) {
  const files = [expected, input, modelOff, ...outputs].map(fingerprint);
  assert.equal(new Set(files.map(f => f.key)).size, files.length, "Reused image evidence");
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./image-score.mjs", import.meta.url)),
    scorer, ...files.map(f => f.path)], { encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || "Scoring failed");
  return JSON.parse(result.stdout);
}
