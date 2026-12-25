import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contentKey, fingerprint } from "./evidence.mjs";
import {
  checkAuditProvenance,
  checkWorkflowProvenance,
  comparePngPixels,
  decodePngRgba,
  isPlantedWorkflow,
  normalizeText,
} from "./model-proof.mjs";

const PNG_SCORERS = new Set(["png-rmse", "ruled-page", "png-rgba-exact"]);
const BOILERPLATE_RE = /^(pass(ed)?|ok|pending|looks good|works|todo|unknown|n\/a|done|fixed|success)$/i;

function checked(ref, label = "workflow artifact") {
  assert(
    ref && typeof ref === "object" && typeof ref.path === "string" && typeof ref.sha256 === "string" && /^[a-f0-9]{64}$/.test(ref.sha256),
    `Require file-backed ${label}`,
  );
  const file = fingerprint(ref.path);
  assert.equal(file.sha256, ref.sha256, "Stale workflow artifact");
  return file;
}

function pngScorerMode(evidence) {
  if (!Array.isArray(evidence) || evidence.length !== 2) return null;
  const [a, b] = evidence.map((e) => e?.score?.mode);
  return a && a === b && PNG_SCORERS.has(a) ? a : null;
}

function matchesExpected(actual, expected, pngMode) {
  if (actual.sha256 === expected.sha256) return true;
  if (!pngMode) return false;
  return comparePngPixels(actual.path, expected.path).match;
}

function sameMeaningfulContent(a, b, pngMode) {
  if (a.sha256 === b.sha256) return true;
  if (pngMode) return comparePngPixels(a.path, b.path).match;
  return contentKey(a) === contentKey(b);
}

function validateArtifactContent(file, pngMode) {
  if (pngMode) decodePngRgba(file.path);
  else contentKey(file);
}

function checkedRetained(flow) {
  if (flow.retained && typeof flow.retained === "object") {
    const file = checked(flow.retained, "retained payload after blocked save");
    if (flow.retainedSha256 !== undefined) {
      assert.equal(flow.retainedSha256, file.sha256, "Retained digest mismatch");
    }
    return file;
  }
  return checked(flow.retainedSha256, "retained payload after blocked save");
}

function assertDistinctKeys(files, existingKeys, message) {
  const seen = new Set(existingKeys);
  for (const file of files) {
    assert(!seen.has(file.key), message);
    seen.add(file.key);
  }
  return seen;
}

function inspectWorkflow(flow, evidence) {
  const provError = checkWorkflowProvenance(flow);
  assert(!provError, provError);

  const pngMode = pngScorerMode(evidence);
  const [sample, hard] = evidence.map((e) => e.files[2]);
  assert.equal(flow.sample, sample.sha256, "Wrong sample");
  assert.equal(flow.replacement, hard.sha256, "Wrong replacement");

  const afterLate = checked(flow.afterLateSample, "afterLateSample race export");
  assert(matchesExpected(afterLate, hard, pngMode), "Stale sample won");

  const observations = ["comparison", "correction", "reopened", "retryHint"].map((key) => flow[key]);
  assert(
    observations.every((s) => {
      if (typeof s !== "string") return false;
      const norm = normalizeText(s);
      return norm.length >= 8 && norm.split(" ").length >= 2 && !BOILERPLATE_RE.test(norm);
    }) && new Set(observations.map(normalizeText)).size === observations.length,
    "Describe the source discrepancy, response, reopened detail and retry hint separately",
  );

  const imperfect = checked(flow.imperfect, "imperfect example");
  const saved = checked(flow.saved, "saved retry download");
  const retained = checkedRetained(flow);
  const recovered = checked(flow.recovered, "recovery download");

  for (const file of [imperfect, saved, retained, recovered, afterLate]) {
    validateArtifactContent(file, pngMode);
  }

  const evidenceKeys = new Set(evidence.flatMap((e) => e.files.map((f) => f.key)));
  const usedKeys = assertDistinctKeys(
    [imperfect, saved, retained, recovered, afterLate],
    evidenceKeys,
    "Keep independent imperfect, race, retained, retry and recovery downloads",
  );

  const passingEvidence = [...evidence[0].files.slice(1), ...evidence[1].files.slice(1)];
  assert(
    !passingEvidence.some((f) => sameMeaningfulContent(f, imperfect, pngMode)),
    "Imperfect example matches verified passing output or reference",
  );
  assert(!sameMeaningfulContent(imperfect, saved, pngMode), "Mistake survived or cosmetic-only correction");

  assert(["edit", "reject"].includes(flow.action), "Correct or reject the mistake");
  if (flow.action === "edit") {
    const wrongFiles = [...evidence[0].files, evidence[1].files[0]];
    assert(!wrongFiles.some((f) => sameMeaningfulContent(f, saved, pngMode)), "Saved sample or input");
    const target = checked(flow.corrected, "intended correction reference");
    validateArtifactContent(target, pngMode);
    assert(!usedKeys.has(target.key), "Keep the intended correction independent");
    assert(!sameMeaningfulContent(imperfect, target, pngMode), "Intended correction matches imperfect example");
    if (pngMode) {
      const cmp = comparePngPixels(saved.path, target.path);
      assert(cmp.match, `Saved pixels differ from intended correction (${cmp.reason ?? `max=${cmp.maxDiff}`})`);
    } else {
      assert.equal(saved.sha256, target.sha256, "Saved bytes differ from intended correction");
    }
  } else {
    assert(matchesExpected(saved, hard, pngMode), "Retry with the verified replacement");
  }

  assert.equal(flow.failedSaveExports, 0, "Blocked save reported success");
  assert(matchesExpected(retained, saved, pngMode), "Lost work after blocked save");
  assert.equal(flow.invalidExports, 0, "Bad input produced an export");
  assert.equal(flow.invalidStatus, "error", "Bad input reported success");
  assert(matchesExpected(recovered, hard, pngMode), "Recovery did not reproduce replacement");

  return isPlantedWorkflow(flow) ? { pass: true, planted: true, countsTowardModelQuality: false } : { pass: true };
}

function assertValidAuditSequence(labels) {
  assert(
    Array.isArray(labels) &&
      labels.includes("td_run_started") &&
      labels.some((s) => ["td_run_finished.ready", "td_run_finished.step_complete"].includes(s)) &&
      labels.some((s) => ["td_export.browser_started", "td_export.host_confirmed"].includes(s)) &&
      labels.every((label) => typeof label === "string" && /^td_[a-z_]+(\.[a-z_]+)?$/.test(label)),
    "Missing expected event labels",
  );
  const startIdx = labels.indexOf("td_run_started");
  const finishIdx = labels.findIndex((s) => s === "td_run_finished.ready" || s === "td_run_finished.step_complete");
  const exportIdx = labels.findIndex((s) => s === "td_export.browser_started" || s === "td_export.host_confirmed");
  assert(startIdx >= 0 && finishIdx > startIdx && exportIdx > finishIdx, "Impossible audit event order");
  const reqIdx = labels.indexOf("td_export.requested");
  if (reqIdx >= 0) {
    assert(reqIdx > finishIdx && reqIdx < exportIdx, "Impossible audit event order");
  }
}

function inspectAudit(ref, id, commit, evidence) {
  const auditFile = checked(ref, "audit capture");
  const evidenceKeys = new Set((evidence ?? []).flatMap((e) => (e.files ?? []).map((f) => f.key)));
  assert(!evidenceKeys.has(auditFile.key), "Reused audit capture file");
  const capture = JSON.parse(readFileSync(auditFile.path, "utf8"));
  assert(capture.id === id && capture.commit === commit, "Wrong audit candidate");
  const provError = checkAuditProvenance(capture);
  assert(!provError, provError);
  const runs = new Set();
  for (const surface of ["web", "panel"]) {
    const { run, probe, expected, observed } = capture[surface];
    assert(
      probe === "audit" && typeof run === "string" && /^[a-z0-9]{10}(-[a-z0-9]{2,16})?$/.test(run) && !runs.has(run),
      "Require separate audit runs",
    );
    runs.add(run);
    assertValidAuditSequence(expected);
    assert(Array.isArray(observed), "Missing observed events");
    assert.deepEqual(observed, expected, "Audit event order or label mismatch");
  }
  return { pass: true };
}

// Report independent gaps even when one capture is missing or malformed.
export function workflowReview(flow, evidence, id, commit) {
  function check(fn) {
    try {
      assert(flow?.id === id && flow.commit === commit, "Missing workflow or wrong candidate");
      return fn();
    } catch (error) {
      return { pass: false, reason: error.message };
    }
  }
  return {
    output: check(() => inspectWorkflow(flow, evidence)),
    localAudit: check(() => inspectAudit(flow.audit, id, commit, evidence)),
  };
}
