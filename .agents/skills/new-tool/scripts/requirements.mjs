import assert from "node:assert/strict";
import { fingerprint } from "./evidence.mjs";
import {
  CORRECTION_AS_MODEL_PROOF_RE,
  normalizeText,
  SCRIPTED_CORRECTION_TEXT_RE,
  STUB_INFERENCE_TEXT_RE,
} from "./model-proof.mjs";

const normalize = normalizeText;
const meaningful = (s) =>
  typeof s === "string" &&
  s.trim().length > 0 &&
  !/^(todo|pending|unknown|n\/a|pass|passed|ok|done|success|looks good|works)$/i.test(normalize(s));

const EDIT_REQUIREMENT_RE = /\b(?:edit(?:ed|ing)?|correct(?:ed|ion)?|reject(?:ed|ion)?|undo|denied\s+save|retry\s+save|review\s+exercise)\b/i;

export function validateBrief({ original, requirements }) {
  assert(meaningful(original), "Preserve the original brief verbatim");
  assert(Array.isArray(requirements) && requirements.length, "Map every instruction to an observable check");
  for (const r of requirements) {
    assert(meaningful(r.instruction) && meaningful(r.check) && typeof r.mandatory === "boolean", "Incomplete requirement");
  }
  assert(requirements.some((r) => r.mandatory), "Identify the required outcome");
  assert.equal(new Set(requirements.map((r) => normalize(r.instruction))).size, requirements.length);
}

function collectCorrectionArtifacts(flow) {
  const keys = new Set();
  const paths = new Set();
  if (!flow || typeof flow !== "object") return { keys, paths };
  const refs = [flow.imperfect];
  if (flow.action === "edit") {
    refs.push(flow.corrected, flow.saved);
    if (flow.retained && typeof flow.retained === "object") refs.push(flow.retained);
    if (flow.retainedSha256 && typeof flow.retainedSha256 === "object") refs.push(flow.retainedSha256);
  }
  for (const ref of refs) {
    if (!ref || typeof ref !== "object" || typeof ref.path !== "string") continue;
    try {
      const file = fingerprint(ref.path);
      keys.add(file.key);
      paths.add(file.path);
    } catch {}
  }
  return { keys, paths };
}

function hasBadFindingProvenance(f) {
  for (const flag of ["stub", "mock", "simulated", "scripted", "planted", "corrected", "fake", "placeholder"]) {
    if (f[flag]) return true;
  }
  const obs = f.observation;
  return (
    STUB_INFERENCE_TEXT_RE.test(obs) ||
    SCRIPTED_CORRECTION_TEXT_RE.test(obs) ||
    CORRECTION_AS_MODEL_PROOF_RE.test(obs)
  );
}

export function assess(brief, findings, evidence, options = {}) {
  validateBrief(brief);
  const inspected = new Map();
  const seenObservations = new Set();
  const correction = collectCorrectionArtifacts(options.flow);
  const rawExportKeys = new Set(evidence.flatMap((e) => (e.files ?? []).slice(2).map((file) => file.key)));

  const rows = brief.requirements.map((r) => {
    const results = findings.filter((f) => f.instruction === r.instruction);
    const f = results[0];
    let status = "unverified";
    if (results.length === 1 && f.status === "missed") status = "missed";
    if (
      results.length === 1 &&
      f.status === "pass" &&
      meaningful(f.observation) &&
      ![r.check, r.instruction].some((s) => normalize(s) === normalize(f.observation)) &&
      !seenObservations.has(normalize(f.observation)) &&
      !hasBadFindingProvenance(f) &&
      Array.isArray(f.files) &&
      f.files.length
    ) {
      const resolved = f.files.map(({ path, sha256 }) => {
        const file = fingerprint(path);
        assert.equal(file.sha256, sha256, "Stale observation");
        return file;
      });
      const usesCorrection = resolved.some((file) => correction.keys.has(file.key) || correction.paths.has(file.path));
      const usesRawExport = resolved.some((file) => rawExportKeys.has(file.key));
      const isEditReq = EDIT_REQUIREMENT_RE.test(`${r.instruction} ${r.check}`);
      const invalidCorrectionCredit = usesCorrection && (usesRawExport || !isEditReq);
      if (!invalidCorrectionCredit) {
        for (const file of resolved) {
          if (r.mandatory && !correction.keys.has(file.key) && !correction.paths.has(file.path)) {
            inspected.set(file.path, file.sha256);
          }
        }
        seenObservations.add(normalize(f.observation));
        status = "pass";
      }
    }
    return { ...r, status, observation: f?.observation ?? "" };
  });
  const missing = evidence.filter(
    ({ files }) =>
      files.length !== 6 ||
      !files.slice(2).some((file) => inspected.has(file.path) && inspected.get(file.path) === file.sha256),
  );
  const complete =
    evidence.length === 2 &&
    !missing.length &&
    evidence[0].files[0].sha256 !== evidence[1].files[0].sha256 &&
    rows.every((r) => !r.mandatory || r.status === "pass");
  return { complete, rows, uninspected: missing.map((e) => e.files[0].path) };
}
