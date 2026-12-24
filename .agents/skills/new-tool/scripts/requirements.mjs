import assert from "node:assert/strict";
import { fingerprint } from "./evidence.mjs";

const normalize = s => s.trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ");
const meaningful = s => typeof s === "string" && s.trim().length > 0 && !/^(todo|pending|unknown|n\/a|pass|passed|ok|done|success|looks good|works)$/i.test(normalize(s));

export function validateBrief({ original, requirements }) {
  assert(meaningful(original), "Preserve the original brief verbatim");
  assert(Array.isArray(requirements) && requirements.length, "Map every instruction to an observable check");
  for (const r of requirements) {
    assert(meaningful(r.instruction) && meaningful(r.check) && typeof r.mandatory === "boolean", "Incomplete requirement");
  }
  assert(requirements.some(r => r.mandatory), "Identify the required outcome");
  assert.equal(new Set(requirements.map(r => normalize(r.instruction))).size, requirements.length);
}

export function assess(brief, findings, evidence) {
  validateBrief(brief);
  const inspected = new Map();
  const rows = brief.requirements.map(r => {
    const results = findings.filter(f => f.instruction === r.instruction);
    const f = results[0];
    let status = "unverified";
    if (results.length === 1 && f.status === "missed") status = "missed";
    if (results.length === 1 && f.status === "pass" && meaningful(f.observation) && ![r.check, r.instruction].some(s => normalize(s) === normalize(f.observation)) &&
        Array.isArray(f.files) && f.files.length) {
      for (const { path, sha256 } of f.files) {
        assert.equal(fingerprint(path).sha256, sha256, "Stale observation");
        if (r.mandatory) inspected.set(path, sha256);
      }
      status = "pass";
    }
    return { ...r, status, observation: f?.observation ?? "" };
  });
  const missing = evidence.filter(({ files }) => files.length !== 6 ||
    !files.slice(2).some(file => inspected.has(file.path) && inspected.get(file.path) === file.sha256));
  const complete = evidence.length === 2 && !missing.length &&
    evidence[0].files[0].sha256 !== evidence[1].files[0].sha256 && rows.every(r => !r.mandatory || r.status === "pass");
  return { complete, rows, uninspected: missing.map(e => e.files[0].path) };
}
