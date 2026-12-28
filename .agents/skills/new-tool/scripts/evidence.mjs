import assert from "node:assert/strict";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { openSync, readSync, closeSync, readFileSync, statSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { approvalOnly, findAdmittedRestrictions, findCopyleft, hasNcText, isUnsettledLabel, matchUseRestrictions, repeatsFlag, resolutionKey } from "./rights-text.mjs";
import { extname, isAbsolute } from "node:path";
import { isTextScorer, textScore } from "./text-score.mjs";
import { CLOSE, closeScore, isCloseScorer } from "./close-score.mjs";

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

export const describeHold = ({ component, license, source, text }) => `[${component}] ${license}, from ${source}: "${text}".`;

// A report field can be a sentence, a list or a { package: license } map.
const statements = value => typeof value === "string" ? [value]
  : Array.isArray(value) ? value.flatMap(statements)
    : value && typeof value === "object" ? Object.entries(value).flatMap(([name, item]) => statements(item).map(text => `${name}: ${text}`))
      : [];

/**
 * License questions only a person outside this workflow can settle, one per component and
 * license. Every source is read, so leaving a license out of the written report does not
 * hide it. Nothing in the report can close a hold: an agent writes the report, and no
 * trusted record of a person's approval exists yet.
 */
export function rightsHolds(intake, license, licenseText) {
  const holds = [];
  const add = (component, source, value, { perStatement = false, ...options } = {}) => {
    for (const text of statements(value)) for (const hit of findCopyleft(text, options)) {
      // Two packages under one license are two decisions. A license file repeats its own name.
      const key = [component, hit.license.toLowerCase().replace(/[^a-z0-9]+/g, ""), ...(perStatement ? [hit.text] : [])].join(" ");
      if (!holds.some(hold => hold.key === key)) holds.push({ key, component, source, ...hit });
    }
  };
  const declarations = [intake?.license, intake?.terms?.license_labels].flat();
  for (const value of [...declarations, intake?.terms?.license_name, intake?.terms?.license_link].flat()) add("Model", "card metadata", value);
  const labels = [...new Set(declarations.filter(isUnsettledLabel))];
  for (const label of labels.length ? labels : [intake?.terms?.license_name].filter(isUnsettledLabel)) {
    if (!holds.some(hold => hold.text === label.trim())) holds.push({ key: "Model " + label, component: "Model", source: "card metadata", license: label, text: "not a license label this workflow can clear" });
  }
  for (const flag of Array.isArray(intake?.review) ? intake.review : []) add("Model", "intake review", flag);
  if (typeof licenseText === "string") {
    add("Model", "pinned license file", licenseText);
    for (const label of [...(hasNcText(licenseText) ? ["noncommercial terms"] : []), ...matchUseRestrictions(licenseText),
      // Most permissive files say this too, next to the permission itself.
      ...(/\ball\s+rights\s+reserved\b/i.test(licenseText) && !/\b(?:permission\s+is\s+(?:hereby\s+)?granted|licen[cs]ed\s+under\s+the\s+(?:mit|bsd|apache|isc|zlib)|redistribution\s+and\s+use|apache\s+license|permission\s+to\s+use[^.]{0,160}\s+is\s+(?:hereby\s+)?granted)\b/i.test(licenseText) ? ["all rights reserved"] : [])])
      holds.push({ key: "Model " + label, component: "Model", source: "pinned license file", license: label, text: licenseText.trim().split("\n")[0].slice(0, 160) });
  }
  if (license && typeof license === "object") {
    add("Model", "terms", license.terms);
    add("Dependency", "dependencies", license.dependencies, { perStatement: true });
    add("Training data", "trainingData", license.trainingData, { trainingData: true, perStatement: true });
    for (const [i, text] of (Array.isArray(license.resolutions) ? license.resolutions : []).entries()) add("Review finding", `resolution ${i + 1}`, text);
  }
  return holds.map(({ key, ...hold }) => hold);
}

// Older intakes have only the summary. When detailed findings exist they must agree with it.
export function validIntake(intake) {
  if (!Array.isArray(intake.blocked) || intake.blocked.length || !Array.isArray(intake.review)
    || intake.status !== (intake.review.length ? "review" : "candidate")) return false;
  if (intake.findings === undefined) return true;
  return intake.findings && !Array.isArray(intake.findings) && typeof intake.findings === "object"
    && Object.values(intake.findings).every(group => Array.isArray(group)
      && group.every(item => item?.severity === "review" && intake.review.includes(item.message)));
}

export function clearRights(intake, rights) {
  assert(validIntake(intake), "Intake is blocked or incomplete");
  assert(rights.model === intake.model && rights.revision === intake.revision && rights.rights === "pass", "Rights record is not a pass for this model and revision");
  const license = report(rights.licenseEvidence, intake);
  assert.equal(license.card, "https://huggingface.co/" + intake.model + "/tree/" + intake.revision, "License report names another card");
  const licenseFile = fingerprint(license.file);
  assert.notEqual(licenseFile.key, fingerprint(rights.licenseEvidence).key, "License text must be separate from license report");
  assert(licenseFile.bytes >= 20 && readFileSync(licenseFile.path, "utf8").trim().length >= 16, "Missing or empty pinned license text");
  assert.equal(license.licenseSha256, licenseFile.sha256, "Pinned license text changed");
  assert.deepEqual(license.flags, intake.review, "Review flags changed");
  assert(Array.isArray(license.resolutions) && license.resolutions.length === intake.review.length, "Record one resolution per review flag");
  for (const text of [license.terms, license.dependencies, license.trainingData])
    assert(!approvalOnly(text), "Unresolved review or training data. Record the evidence behind the approval");
  const fields = [license.terms, license.dependencies, license.trainingData, ...license.resolutions];
  for (const text of fields)
    assert(typeof text === "string" && text.trim().length >= 12 && !/\b(pending|unknown|todo|unresolved)\b|more\s+information\s+needed/i.test(text), "Unresolved review or training data");
  const keys = new Set();
  for (const [i, text] of license.resolutions.entries()) {
    assert(!approvalOnly(text) && !intake.review.some(flag => repeatsFlag(flag, text)), `Resolution ${i + 1} repeats its flag. Record what you found and where`);
    const key = resolutionKey(text);
    assert(!keys.has(key), `Resolution ${i + 1} copies another resolution. Record one finding per flag`);
    keys.add(key);
  }
  for (const [name, text] of [["terms", license.terms], ["dependencies", license.dependencies],
    ["trainingData", license.trainingData], ...license.resolutions.map((text, i) => [`resolution ${i + 1}`, text])]) {
    const [hit] = findAdmittedRestrictions(text, { trainingData: name === "trainingData" });
    assert(!hit, hit && `Rights cannot pass: ${name} records ${hit.label} ("${hit.text}")`);
  }
  const holds = rightsHolds(intake, license, readFileSync(licenseFile.path, "utf8"));
  assert(!holds.length, `Human hold: ${holds.length} rights ${holds.length === 1 ? "decision" : "decisions"} open. ${holds.map(describeHold).join(" ")}`);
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

/**
 * A pin this project made from the pinned original names its parent in `derivedFrom` (a
 * file in the upstream repo, or "weights" when there was no ONNX file). It counts only with
 * the match-model report that ran these exact bytes against the original's answers.
 */
export function clearDerived(intake, pin, conversion) {
  assert(typeof conversion === "string", "Set rights.conversion to the match-model report for " + pin.name);
  const found = report(conversion, intake);
  const row = [...(Array.isArray(found.candidates) ? found.candidates : []), found].find(r => (r.onnx?.sha256 ?? r.sha256) === pin.sha256);
  assert(row, "The match-model report ran another file");
  assert(["pass", "review"].includes(found.verdict) && (found.backends?.wasm?.pass ?? row.pass) === true, "The converted file does not match the original on the processor");
  return fingerprint(conversion);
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
    scoreEvidence({ ...run, scorer: checks.scorer, modelOff: checks.modelOff }, checks.outputEvidence);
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

export function exportExtension({ scorer, expected }) {
  if (scorer === undefined) return extname(expected);
  if (scorer === "row-labels") return ".csv";
  if (scorer === "punctuation") return ".txt";
  if (isCloseScorer(scorer)) return CLOSE[scorer];
  assert(["png-rmse", "ruled-page", "png-rgba-exact"].includes(scorer), "Unknown scorer");
  return ".png";
}

// Existing generated browser specs import this name.
export { scoreEvidence as imageScore };

export function scoreEvidence({ scorer, input, expected, modelOff }, ...outputs) {
  assert(scorer && outputs.length, "Require a scorer and an export");
  exportExtension({ scorer });
  const files = [expected, input, modelOff, ...outputs].map(fingerprint);
  assert.equal(new Set(files.map(f => f.key)).size, files.length, "Reused evidence");
  if (isTextScorer(scorer)) return textScore(scorer, files);
  if (isCloseScorer(scorer)) return closeScore(scorer, files);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("./image-score.mjs", import.meta.url)),
    scorer, ...files.map(f => f.path)], { encoding: "utf8", timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || "Scoring failed");
  return JSON.parse(result.stdout);
}
