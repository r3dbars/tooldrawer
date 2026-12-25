import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { fingerprint } from "./evidence.mjs";
import {
  hasCorrectionAsModelProofText,
  hasMadeUpResultText,
  hasScriptedCorrectionText,
  hasStubInferenceText,
  normalizeText,
  walkProvenance,
} from "./model-proof.mjs";

const normalize = normalizeText;
const meaningful = (s) =>
  typeof s === "string" &&
  s.trim().length > 0 &&
  !/^(todo|pending|unknown|n\/a|pass|passed|ok|done|success|looks good|works)$/i.test(normalize(s));

// Match explicit user-edit/override/save-retry requirements without accidentally
// matching raw model jobs like "Correct sideways scans" or "Reject damaged files".
const EDIT_REQUIREMENT_RE =
  /\b(?:manual(?:ly)?\s+(?:edit|correct|rotat|adjust|override|fix|revis|crop|trim|merge|rename)|(?:user|human)\s+(?:edit|correct|adjust|override|fix|revis|reject|rename|merge)|override\b|undo\b|redo\b|re-?save\b|before\s+saving\b|in\s+(?:the\s+)?(?:ui|editor|panel)\b|edit(?:ed|ing)?\s+(?:a\s+|the\s+)?(?:typo|mistake|text|caption|label|speaker|output|export|result)|reject(?:ed|ing)?\s+(?:a\s+|the\s+)?(?:bad|wrong|imperfect|mistake|suggestion|output)|denied\s+save|blocked\s+save|retry\s+save|review\s+exercise|save\s+updated\s+(?:png|jpg|webp|wav|mp4|txt|json|csv|srt|vtt|file|export|output))\b/i;

const FINDING_BAD_VALUE_RE =
  /\b(?:script(?:ed)?|simulat(?:ed|ion)|mock(?:ed)?|stub(?:bed)?|fake|dummy|placeholder|hard[-_ ]?coded|fabricated|playwright|puppeteer)\b/i;

// Two observations are the same when only articles, tense or the way a number is written
// differ. Signs, decimals, units, comparisons and every other word keep them apart.
const SAME_WORD = new Map(Object.entries({ was: "is", were: "is", are: "is", had: "has", have: "has", both: "2",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10" }));
const observationKey = (s) => {
  const text = String(s ?? "").normalize("NFKC").replace(/[\p{Cf}\u2713\u2714\u2611\u2705\ufe0f]/gu, "").replace(/[\u2212\u2013](?=\.?\d)/g, "-");
  // Quoted words are what the result shows, so they are compared exactly.
  const tokens = text.match(/(?<!\p{L})['"\u201c\u2018][^'"\u201c\u201d\u2018\u2019]{1,80}['"\u201d\u2019](?!\p{L})|(?<![\p{L}\p{M}\p{N}])[-+]?(?:\d+|\.\d)\d*(?:[.,:/]\d+)*|\d+(?:[.,:/]\d+)*|\p{L}[\p{L}\p{M}]*(?:['\u2019]\p{L}+)?[+#]*|[^\s\p{L}\p{M}\p{N}.,;:!?()'"\u201c\u201d\u2018\u2019\u2010-\u2015-]/gu) ?? [];
  return tokens
    // "A" names something in "Option A", and is an article at the start or in lower case.
    .filter((word, i) => !/^(?:an?|the|An|The)$/.test(word) && !(word === "A" && i === 0 && /^\p{Ll}/u.test(tokens[1] ?? "") && !/^(?:is|was|has)$/.test(tokens[1])))
    .map((word) => /^['"\u201c\u2018]/.test(word) ? word : SAME_WORD.get(word.toLowerCase()) ?? word.toLowerCase())
    .join(" ");
};

function canonPath(p) {
  if (typeof p !== "string" || !p) return p;
  try { return realpathSync(p); } catch { return p; }
}

export function validateBrief({ original, requirements }) {
  assert(meaningful(original), "Preserve the original brief verbatim");
  assert(Array.isArray(requirements) && requirements.length, "Map every instruction to an observable check");
  for (const r of requirements) {
    assert(meaningful(r.instruction) && meaningful(r.check) && typeof r.mandatory === "boolean", "Incomplete requirement");
  }
  assert(requirements.some((r) => r.mandatory), "Identify the required outcome");
  assert.equal(new Set(requirements.map((r) => normalize(r.instruction))).size, requirements.length);
}

function collectCorrectionArtifacts(flow, rawExportShas) {
  const keys = new Set();
  const paths = new Set();
  const shas = new Set();
  if (!flow || typeof flow !== "object") return { keys, paths, shas };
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
      if (!rawExportShas.has(file.sha256)) shas.add(file.sha256);
    } catch {}
  }
  return { keys, paths, shas };
}

export function hasBadFindingProvenance(f, { isEditReq = false, usesRawExport = false } = {}) {
  const badFlags = ["stub", "mock", "simulated", "scripted", "fake", "placeholder", "syntheticInference", "fabricated"];
  if (!isEditReq || usesRawExport) badFlags.push("planted", "corrected");
  const nestedHit = walkProvenance(f, {
    badFlags,
    badValueFields: ["source", "origin", "method", "mode", "driver", "runner", "actor"],
    badValueRe: FINDING_BAD_VALUE_RE,
    prefix: "finding",
  });
  if (nestedHit) return true;
  const obs = f?.observation;
  return (
    hasStubInferenceText(obs) ||
    ((!isEditReq || usesRawExport) && hasMadeUpResultText(obs)) ||
    hasScriptedCorrectionText(obs) ||
    hasCorrectionAsModelProofText(obs)
  );
}

export function isEditRequirement(r) {
  if (!r) return false;
  if (r.kind === "edit" || r.kind === "raw") return r.kind === "edit";
  return EDIT_REQUIREMENT_RE.test(`${r.instruction} ${r.check}`);
}

export function assess(brief, findings, evidence, options = {}) {
  validateBrief(brief);
  assert(Array.isArray(findings), "Findings must be an array");
  const safeEvidence = Array.isArray(evidence) ? evidence : [];
  const inspected = new Map();
  const seenObservations = new Set();
  const rawExportKeys = new Set(safeEvidence.flatMap((e) => (e.files ?? []).slice(2).map((file) => file.key)));
  const rawExportShas = new Set(safeEvidence.flatMap((e) => (e.files ?? []).slice(2).map((file) => file.sha256)));
  const fixtureKeys = new Set(safeEvidence.flatMap((e) => (e.files ?? []).slice(0, 2).map((file) => file.key)));
  const fixturePaths = new Set(safeEvidence.flatMap((e) => (e.files ?? []).slice(0, 2).map((file) => canonPath(file.path))));
  const correction = collectCorrectionArtifacts(options.flow, rawExportShas);
  let hasDishonestFinding = false;

  const rows = brief.requirements.map((r) => {
    const results = findings.filter((f) => f && f.instruction === r.instruction);
    const f = results[0];
    let status = "unverified";
    if (results.length === 1 && f.status === "missed") status = "missed";
    if (results.length === 1 && f.status === "pass") {
      const normObs = meaningful(f.observation) ? normalize(f.observation) : "";
      const isEditReq = isEditRequirement(r);
      const obsKey = observationKey(f?.observation) || normObs;
      const isDuplicateObs = Boolean(normObs) && seenObservations.has(obsKey);
      const repeatsPrompt = Boolean(normObs) && [r.check, r.instruction].some((s) => normalize(s) === normObs);
      const validFiles =
        Array.isArray(f.files) &&
        f.files.length > 0 &&
        f.files.every((item) => item && typeof item.path === "string" && typeof item.sha256 === "string");
      const resolved = validFiles
        ? f.files.map(({ path, sha256 }) => {
            const file = fingerprint(path);
            assert.equal(file.sha256, sha256, "Stale observation");
            return file;
          })
        : [];
      const usesRawExport = resolved.some((file) => rawExportKeys.has(file.key));
      const usesCorrection = resolved.some(
        (file) =>
          !rawExportKeys.has(file.key) &&
          (correction.keys.has(file.key) || correction.paths.has(file.path) || correction.shas.has(file.sha256)),
      );
      // Match fixtures by inode/canonical path (NOT sha256) so legitimate byte-exact
      // outputs like checks.outputEvidence or workflow.recovered aren't falsely flagged.
      const citesOnlyFixtures =
        resolved.length > 0 &&
        resolved.every((file) => fixtureKeys.has(file.key) || fixturePaths.has(file.path));
      const badProv = hasBadFindingProvenance(f, { isEditReq, usesRawExport });
      const invalidCorrectionCredit = usesCorrection && (usesRawExport || !isEditReq);

      if (isDuplicateObs || badProv || invalidCorrectionCredit || citesOnlyFixtures) {
        hasDishonestFinding = true;
      } else if (normObs && !repeatsPrompt && resolved.length) {
        for (const file of resolved) {
          if (r.mandatory && !usesCorrection) {
            inspected.set(file.path, file.sha256);
          }
        }
        seenObservations.add(obsKey);
        status = "pass";
      }
    }
    return { ...r, status, observation: f?.observation ?? "" };
  });

  const missing = safeEvidence.filter(
    ({ files }) =>
      !Array.isArray(files) ||
      files.length !== 6 ||
      !files.slice(2).some((file) => {
        const p = canonPath(file.path);
        return inspected.has(p) && inspected.get(p) === file.sha256;
      }),
  );
  const complete =
    !hasDishonestFinding &&
    safeEvidence.length === 2 &&
    !missing.length &&
    safeEvidence[0].files[0].sha256 !== safeEvidence[1].files[0].sha256 &&
    rows.every((r) => !r.mandatory || r.status === "pass");
  return { complete, rows, uninspected: missing.map((e) => e.files[0].path) };
}
