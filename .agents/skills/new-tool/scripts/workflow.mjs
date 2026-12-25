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

const FORBIDDEN_AUDIT_KEYS = new Set([
  "transcript", "prompt", "filepath", "filename", "inputpath", "outputpath", "usertext", "content", "email",
]);
const AUDIT_PII_OR_PATH_RE =
  /[\w.%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}|file:\/\/|(?:^|[\s"'=:/])(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|[A-Za-z]:\\)|\b(?:patient|ssn|dob)\b[^.\n]{0,24}\d/i;
const AUDIT_URL_RE = /https?:\/\/[^\s"']+/i;
const ALLOWED_AUDIT_HOSTS = new Set(["tooldrawer.app", "127.0.0.1", "localhost"]);
const ALLOWED_AUDIT_PARAMS = new Set(["td_probe", "td_qa_run"]);
const TERMINAL_EXPORT_FAILS = new Set([
  "td_export.declined", "td_export.failed", "td_export.timeout", "td_export.unsupported",
]);

function isSafeAuditUrl(str) {
  try {
    const u = new URL(str.trim());
    if (u.username || u.password || u.hash || !["http:", "https:"].includes(u.protocol)) return false;
    if (u.searchParams.size !== new Set(u.searchParams.keys()).size) return false;
    if (u.searchParams.has("td_qa_run") && !/^[a-z0-9-]{1,40}$/i.test(u.searchParams.get("td_qa_run"))) return false;
    if (!ALLOWED_AUDIT_HOSTS.has(u.hostname.toLowerCase())) return false;
    if (u.hostname.toLowerCase() === "tooldrawer.app" && u.protocol !== "https:") return false;
    if (u.searchParams.get("td_probe") !== "audit") return false;
    if (!/^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)?)?$/i.test(u.pathname)) return false;
    for (const key of u.searchParams.keys()) {
      if (!ALLOWED_AUDIT_PARAMS.has(key)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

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
  assert(
    Array.isArray(evidence) && evidence.length === 2 && evidence.every((e) => Array.isArray(e?.files) && e.files.length === 6),
    "Missing verified two-case evidence",
  );
  const [a, b] = evidence.map((e) => e?.score?.mode);
  if (a === undefined && b === undefined) return null;
  assert(a && a === b && PNG_SCORERS.has(a), "Unsupported or mismatched PNG scorer mode");
  return a;
}

function matchesExpected(actual, expected, pngMode, { repeat = true } = {}) {
  if (!pngMode) return actual.sha256 === expected.sha256;
  if (actual.sha256 === expected.sha256) {
    assert(decodePngRgba(actual.path).hasContrast, "Flat or blank PNG image");
    return true;
  }
  return comparePngPixels(actual.path, expected.path, { mode: pngMode, repeat }).match;
}

function sameMeaningfulContent(a, b, pngMode) {
  if (a.sha256 === b.sha256) return true;
  if (pngMode) {
    const cmp = comparePngPixels(a.path, b.path, { mode: "png-rgba-exact" });
    return cmp.match || (cmp.maxDiff <= 4 && cmp.meanDiff <= 0.05);
  }
  return contentKey(a) === contentKey(b);
}

function validateArtifactContent(file, pngMode) {
  if (pngMode) {
    const decoded = decodePngRgba(file.path);
    assert(decoded.hasContrast, "Flat or blank PNG image");
  } else {
    contentKey(file);
  }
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
  validateArtifactContent(sample, pngMode);
  validateArtifactContent(hard, pngMode);
  assert(!sameMeaningfulContent(sample, hard, pngMode), "Sample and replacement must produce contrasting outputs");
  assert.equal(flow.sample, sample.sha256, "Wrong sample");
  assert.equal(flow.replacement, hard.sha256, "Wrong replacement");

  const afterLate = checked(flow.afterLateSample, "afterLateSample race export");
  validateArtifactContent(afterLate, pngMode);
  assert(matchesExpected(afterLate, hard, pngMode, { repeat: true }), "Stale sample won");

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

  for (const file of [imperfect, saved, retained, recovered]) {
    validateArtifactContent(file, pngMode);
  }

  if (pngMode) {
    const rawRefShas = new Set([
      evidence[0].files[0].sha256, evidence[0].files[1].sha256,
      evidence[1].files[0].sha256, evidence[1].files[1].sha256,
    ]);
    for (const file of [afterLate, saved, retained, recovered]) {
      assert(!rawRefShas.has(file.sha256), "Copied raw reference or input PNG bytes");
    }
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
      assert.notEqual(saved.sha256, target.sha256, "Copied reference PNG bytes");
      assert.notEqual(retained.sha256, target.sha256, "Copied reference PNG bytes into retained payload");
      const cmp = comparePngPixels(saved.path, target.path, { mode: pngMode, repeat: false });
      assert(cmp.match, `Saved pixels differ from intended correction (${cmp.reason ?? `max=${cmp.maxDiff}, rmse=${cmp.rmse.toFixed(3)}`})`);
      if (pngMode !== "png-rgba-exact") {
        const impCmp = comparePngPixels(imperfect.path, target.path, { mode: pngMode, repeat: false });
        if (Number.isFinite(impCmp.rmse)) {
          const localizedGain = impCmp.maxDiff >= 32 && cmp.rmse <= impCmp.rmse * 0.5;
          assert(cmp.rmse < impCmp.rmse && (cmp.rmse + 2 < impCmp.rmse || localizedGain), "Edited PNG lacks meaningful margin over imperfect example");
        }
      }
    } else {
      assert.equal(saved.sha256, target.sha256, "Saved bytes differ from intended correction");
    }
  } else {
    assert(matchesExpected(saved, hard, pngMode, { repeat: true }), "Retry with the verified replacement");
  }

  assert.equal(flow.failedSaveExports, 0, "Blocked save reported success");
  assert(matchesExpected(retained, saved, pngMode, { repeat: true }), "Lost work after blocked save");
  assert.equal(flow.invalidExports, 0, "Bad input produced an export");
  assert.equal(flow.invalidStatus, "error", "Bad input reported success");
  assert(matchesExpected(recovered, hard, pngMode, { repeat: true }), "Recovery did not reproduce replacement");

  return isPlantedWorkflow(flow) ? { pass: true, planted: true, countsTowardModelQuality: false } : { pass: true };
}

export function findAuditLeak(node, keyPath = "", depth = 0) {
  if (node == null) return null;
  if (depth > 16) return `Excessively nested audit object at ${keyPath}`;
  if (typeof node === "string") {
    if (AUDIT_PII_OR_PATH_RE.test(node)) return `Telemetry content or path leak at ${keyPath}`;
    if (AUDIT_URL_RE.test(node) && !isSafeAuditUrl(node)) {
      return `Telemetry URL leak at ${keyPath}`;
    }
    return null;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const hit = findAuditLeak(node[i], `${keyPath}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof node === "object") {
    for (const [k, v] of Object.entries(node)) {
      const next = keyPath ? `${keyPath}.${k}` : k;
      const normKey = k.toLowerCase().replace(/[_-]/g, "");
      if (FORBIDDEN_AUDIT_KEYS.has(normKey)) return `Forbidden telemetry content field: ${next}`;
      const hit = findAuditLeak(v, next, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function assertValidAuditSequence(labels) {
  assert(
    Array.isArray(labels) &&
      labels.length > 0 &&
      labels.every((label) => typeof label === "string" && /^td_[a-z_]+(\.[a-z_]+)?$/.test(label)),
    "Missing expected event labels",
  );
  const sawAnyRequested = labels.includes("td_export.requested");
  let inFlight = false;
  let canExport = false;
  let exportRequested = false;
  let hasStarted = false;
  let hasReady = false;
  let sawExport = false;

  for (const label of labels) {
    if (label === "td_run_started") {
      assert(!inFlight && !exportRequested, "Impossible audit event order");
      inFlight = true;
      canExport = false;
      hasStarted = true;
    } else if (label === "td_run_finished.ready" || label === "td_run_finished.step_complete") {
      assert(inFlight, "Impossible audit event order");
      inFlight = false;
      canExport = true;
      hasReady = true;
    } else if (label.startsWith("td_run_finished.")) {
      assert(inFlight, "Impossible audit event order");
      inFlight = false;
      canExport = false;
      exportRequested = false;
    } else if (label === "td_export.requested") {
      assert(canExport && !inFlight && !exportRequested, "Impossible audit event order");
      exportRequested = true;
    } else if (TERMINAL_EXPORT_FAILS.has(label)) {
      assert(canExport && !inFlight, "Impossible audit event order");
      if (sawAnyRequested) assert(exportRequested, "Impossible audit event order");
      exportRequested = false;
      canExport = sawAnyRequested;
    } else if (label === "td_export.browser_started" || label === "td_export.host_confirmed") {
      assert(canExport && !inFlight, "Impossible audit event order");
      if (sawAnyRequested) assert(exportRequested, "Impossible audit event order");
      exportRequested = false;
      sawExport = true;
    }
  }
  assert(hasStarted && hasReady && sawExport, "Missing expected event labels");
  assert(!inFlight && !exportRequested, "Impossible audit event order");
}

function checkNegativeAuditEvents(surfaceData, surface) {
  for (const field of ["blockedObserved", "invalidObserved"]) {
    const events = surfaceData[field];
    if (events === undefined) continue;
    assert(Array.isArray(events), `Invalid ${field} array on ${surface}`);
    for (const ev of events) {
      assert(
        ev !== "td_run_finished.ready" &&
          ev !== "td_run_finished.step_complete" &&
          !String(ev).startsWith("td_export."),
        `Blocked or invalid attempt emitted false success (${ev}) on ${surface}`,
      );
    }
  }
  if (surfaceData.deniedObserved !== undefined) {
    assert(Array.isArray(surfaceData.deniedObserved), `Invalid deniedObserved array on ${surface}`);
    for (const ev of surfaceData.deniedObserved) {
      assert(
        ev !== "td_export.browser_started" && ev !== "td_export.host_confirmed",
        `Denied save emitted false export success (${ev}) on ${surface}`,
      );
    }
  }
}

function collectWorkflowFileKeys(flow) {
  const keys = new Set();
  for (const field of ["imperfect", "saved", "retained", "retainedSha256", "recovered", "afterLateSample", "corrected"]) {
    const ref = flow?.[field];
    if (ref && typeof ref === "object" && typeof ref.path === "string") {
      try { keys.add(fingerprint(ref.path).key); } catch {}
    }
  }
  return keys;
}

export function inspectAudit(ref, id, commit, evidence, flow) {
  const auditFile = checked(ref, "audit capture");
  const evidenceKeys = new Set((evidence ?? []).flatMap((e) => (e.files ?? []).map((f) => f.key)));
  const workflowKeys = collectWorkflowFileKeys(flow);
  assert(!evidenceKeys.has(auditFile.key) && !workflowKeys.has(auditFile.key), "Reused audit capture file");
  const capture = JSON.parse(readFileSync(auditFile.path, "utf8"));
  assert(capture.id === id && capture.commit === commit, "Wrong audit candidate");
  const provError = checkAuditProvenance(capture);
  assert(!provError, provError);
  const leak = findAuditLeak(capture);
  assert(!leak, leak);
  const runs = new Set();
  for (const surface of ["web", "panel"]) {
    const surfaceData = capture[surface];
    assert(surfaceData && typeof surfaceData === "object", `Missing ${surface} audit capture`);
    const { run, probe, expected, observed } = surfaceData;
    assert(
      probe === "audit" && typeof run === "string" && /^[a-z0-9]{10}(-[a-z0-9]{2,16})?$/.test(run) && !runs.has(run),
      "Require separate audit runs",
    );
    runs.add(run);
    assertValidAuditSequence(expected);
    assert(Array.isArray(observed), "Missing observed events");
    assert.deepEqual(observed, expected, "Audit event order or label mismatch");
    checkNegativeAuditEvents(surfaceData, surface);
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
    localAudit: check(() => inspectAudit(flow.audit, id, commit, evidence, flow)),
  };
}
