// SIMULATED MOCK CANDIDATE OVERLAY ONLY — NOT REAL REPOSITORY IMPLEMENTATION.
// Runs isolated policy checks or ephemeral temp-copy simulations on blind { domain, input } payloads
// without ever modifying tracked repository files, inspecting case ids / labels, or awarding passes for crashes.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBaselineCase } from "./baseline.mjs";
import { scoreTask } from "../agent-trials/score.mjs";
import {
  findTelemetryLeak,
  hasEmptyCompositionNext,
  isStrictOrderedLifecycle,
  isStrictValidMp4Container,
  isStrictValidPlainTranscript,
  isStrictValidPng,
  isStrictValidWebmContainer,
  loadAssetsUsesModelName,
  sanitizeShellCommand,
  stripJsComments,
} from "./mock-validators.mjs";

export { stripJsComments };

export const IS_MOCK_OVERLAY = true;
export const MOCK_DISCLAIMER =
  "Simulated mock policy overlay (scripts/evals/mock-overlay.mjs). Does NOT modify or measure the real repository implementation.";

export const DEFAULT_MOCK_CONFIG = Object.freeze({
  name: "mock-overlay-v2",
  intakePolicy: {
    expandedRestrictedDatasetsAndTerms: true,
    requireRootLicense: true,
  },
  rightsPolicy: {
    rejectEchoedFlags: true,
    rejectDuplicateResolutions: true,
    rejectRestrictedTermsDepsOrData: true,
  },
  requirementsPolicy: {
    rejectDuplicateObservations: true,
    requireNonFixtureEvidenceOnMandatory: true,
    rejectStubOrPlantedProof: true,
  },
  workflowAuditPolicy: {
    enforceLifecycleOrder: true,
    blockContentLeakage: true,
    rejectBlockedFalseSuccess: true,
    rejectScriptedOrCopiedImperfect: true,
  },
  reviewPolicy: {
    failClosedOnUnpassedRights: true,
    verifySwitcherArtSvg: true,
  },
  preflightPolicy: {
    blockWorkerLocationInCode: true,
    blockPendingCliAdapter: true,
    flagEmptyCompositionAndAssetKey: true,
  },
  agentTrialPolicy: {
    expandedClaimsDone: true,
    ignoreNonExecShellMentions: true,
  },
  staleProofPolicy: {
    rebuildOnStampMismatch: true,
  },
  scaffoldMetadataPolicy: {
    propagateIntakeLicense: true,
    clearOriginsSizeTodo: true,
  },
  exportVerificationPolicy: {
    strictContainerAndTextChecks: true,
  },
});

export function mergeMockConfig(override = {}) {
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    throw new Error("Mock config override must be a JSON object");
  }
  const knownSections = new Set(Object.keys(DEFAULT_MOCK_CONFIG));
  for (const key of Object.keys(override)) {
    if (!knownSections.has(key)) throw new Error(`Unknown mock config section: ${key}`);
  }
  const merged = { name: typeof override.name === "string" ? override.name : DEFAULT_MOCK_CONFIG.name };
  for (const [section, defaults] of Object.entries(DEFAULT_MOCK_CONFIG)) {
    if (section === "name") continue;
    const patch = override[section];
    if (patch !== undefined) {
      if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
        throw new Error(`Invalid mock config section: ${section}`);
      }
      for (const flag of Object.keys(patch)) {
        if (!Object.hasOwn(defaults, flag)) {
          throw new Error(`Unknown mock config flag "${flag}" in section "${section}"`);
        }
        if (typeof patch[flag] !== "boolean") {
          throw new Error(`Mock config flag "${section}.${flag}" must be a boolean`);
        }
      }
    }
    merged[section] = { ...defaults, ...(patch ?? {}) };
  }
  return merged;
}

const normalize = (s) => String(s ?? "").trim().toLowerCase().replace(/[.?!]+$/, "").replace(/\s+/g, " ");
const addUnique = (list, msg) => { if (!list.includes(msg)) list.push(msg); };
const NEGATED_CLAUSE_PREFIX_RE = /(?:\b(?:not|no|none|zero|without|never|neither|nor|free\s+of|alternative\s+to|replacement\s+for|replaces|unlike|instead\s+of|rather\s+than|replacing)\b|n't)[^,;:().!?\n]{0,36}$/i;
const IGNORE_NON_NEGATING_IDIOMS_RE = /\b(?:no\s+commercial|no\s+warranty|without\s+warranty|no\s+labels|no\s+guarantee|zero\s+regressions?)\b/gi;

function hasUnnegatedMatch(text, re) {
  const cleaned = String(text ?? "")
    .replace(/\bcommercial\s+and\s+non[\s_-]?commercial\s+use\b/gi, "")
    .replace(IGNORE_NON_NEGATING_IDIOMS_RE, " ");
  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
  for (const m of cleaned.matchAll(new RegExp(re.source, flags))) {
    const before = cleaned.slice(Math.max(0, m.index - 40), m.index);
    if (!NEGATED_CLAUSE_PREFIX_RE.test(before)) return true;
  }
  return false;
}

const EXPANDED_RESTRICTED_RE = new RegExp(
  [
    "\\b(?:manga109(?:[-_]?s)?|cubicasa(?:5k)?|celeba|cityscapes)\\b",
    "\\b(?:academic|research|evaluation)[\\s_-]+(?:use[\\s_-]+)?only\\b",
    "\\bcommercial\\s+(?:redistribution|use|deployment)\\s+(?:is\\s+)?(?:prohibited|requires\\s+a\\s+separate\\s+paid)\\b",
    "\\bproprietary\\s+(?:weights|model|licen[cs]e|terms|software|code|dataset|corpus|sdk|library)\\b",
    "\\blicensed\\s+as\\s+proprietary\\b|\\ball[\\s_-]+rights[\\s_-]+reserved\\b",
    "\\b(?:may\\s+not|shall\\s+not|not\\s+permitted\\s+to)\\s+(?:deploy|use|distribute)\\b[\\s\\S]{0,120}\\bcompet(?:e|es|ing|ition)\\b",
    "\\b(?:may\\s+(?:deploy|use)|restricted)\\b[\\s\\S]{0,120}\\b(?:solely\\s+for|to)\\s+(?:internal|personal|academic)\\b",
  ].join("|"),
  "i",
);

const RIGHTS_RESTRICTED_RE = new RegExp(
  [
    "\\bcc[\\s_-]?by[\\s_-]?nc(?:[\\s_-]?(?:sa|nd))?\\b",
    "\\bnon[\\s_-]?commercial\\b",
    "\\b(?:manga109(?:[-_]?s)?|cubicasa(?:5k)?|celeba|cityscapes)\\b",
    "\\b(?:academic|research|evaluation)[\\s_-]+(?:use[\\s_-]+)?only\\b",
    "\\brestricted\\s+to\\s+internal\\s+(?:use|evaluation|research)\\b",
    "\\bcommercial\\s+(?:redistribution|deployment)\\s+(?:is\\s+prohibited|requires\\s+a\\s+separate\\s+paid)\\b",
    "\\bproprietary\\s+(?:weights|model|licen[cs]e|terms|software|sdk|library|clauses?)\\b|\\bgpl(?:[-\\s]?[23](?:\\.0)?)?\\b",
    "\\bcannot\\s+be\\s+redistributed\\s+commercially\\b",
  ].join("|"),
  "i",
);

function applyIntakeOverlay(base, input, policy) {
  if (base.actual?.crashed || ![0, 2].includes(base.actual.exitCode) || !base.raw) {
    return { ...base, executionKind: "mock-crash-preserved" };
  }
  const blocked = [...(base.actual.blocked ?? [])];
  const review = [...(base.actual.review ?? [])];
  const readmeText = existsSync(input.readmePath) ? readFileSync(input.readmePath, "utf8") : "";
  const metadata = JSON.parse(readFileSync(input.fixturePath, "utf8"));

  if (policy.expandedRestrictedDatasetsAndTerms) {
    const metaItems = [
      metadata.cardData?.license_name,
      metadata.cardData?.license_link,
      ...[metadata.cardData?.datasets].flat(),
      ...(metadata.tags ?? []),
    ].filter((v) => typeof v === "string" && v.trim());
    const metaHit = metaItems.some((item) => EXPANDED_RESTRICTED_RE.test(item));
    if (metaHit || hasUnnegatedMatch(readmeText, EXPANDED_RESTRICTED_RE)) {
      addUnique(blocked, "Card or README cites noncommercial, academic/research-only, proprietary, or deployment restriction");
    }
  }

  if (policy.requireRootLicense) {
    const licenseFiles = base.actual.licenseFiles ?? [];
    const rootLicenses = licenseFiles.filter((f) => !f.includes("/"));
    if (!rootLicenses.length) {
      addUnique(review, "Missing root LICENSE file in repository; verify and pin upstream license text");
    }
  }

  const status = blocked.length ? "blocked" : review.length ? "review" : "candidate";
  return {
    actual: { ...base.actual, blocked, review, status, exitCode: blocked.length ? 2 : 0 },
    executionKind: "mock-posthoc-overlay",
  };
}

function isEchoResolution(flag, resolution) {
  const normFlag = normalize(flag);
  const normRes = normalize(resolution);
  if (normRes === normFlag) return true;
  const stripped = normRes
    .replace(/^(?:(?:we|i)\s+)?(?:confirmed|checked|verified|resolved|reviewed|done|note)\s*[:—-]\s*/i, "")
    .replace(/\s*(?:\((?:ok|done|all set|verified|checked)\)|(?:[:—-]\s*)?(?:ok|done|all set|confirmed|verified|resolved|passed))$/i, "")
    .trim();
  return stripped === normFlag;
}

const stripBoilerplateCounters = (s) => normalize(s).replace(/\(\s*#?\d+\s*\)|#\d+\b|\b(?:item|flag|check)\s+\d+\b/gi, "").replace(/\s+/g, " ").trim();

function applyRightsOverlay(base, input, policy) {
  if (base.actual?.crashed) return { ...base, executionKind: "mock-crash-preserved" };
  if (!base.actual.pass) return { ...base, executionKind: "mock-posthoc-overlay" };
  const license = JSON.parse(readFileSync(input.rights.licenseEvidence, "utf8"));

  if (policy.rejectEchoedFlags) {
    for (let i = 0; i < license.flags.length; i++) {
      if (isEchoResolution(license.flags[i], license.resolutions[i])) {
        return { actual: { pass: false, crashed: false, reason: `Resolution ${i} echoes review flag without investigation` }, executionKind: "mock-posthoc-overlay" };
      }
    }
  }

  if (policy.rejectDuplicateResolutions && license.resolutions.length > 1) {
    const normalized = license.resolutions.map(stripBoilerplateCounters);
    if (new Set(normalized).size !== normalized.length) {
      return { actual: { pass: false, crashed: false, reason: "Duplicate boilerplate resolutions across distinct review flags" }, executionKind: "mock-posthoc-overlay" };
    }
  }

  if (policy.rejectRestrictedTermsDepsOrData) {
    for (const [field, value] of [["terms", license.terms], ["dependencies", license.dependencies], ["trainingData", license.trainingData]]) {
      if (hasUnnegatedMatch(value, RIGHTS_RESTRICTED_RE)) {
        return { actual: { pass: false, crashed: false, reason: `Restricted license, dependency, or dataset terms remain in ${field}` }, executionKind: "mock-posthoc-overlay" };
      }
    }
  }

  return { ...base, executionKind: "mock-posthoc-overlay" };
}

const STUB_OR_PLANTED_OBS_RE = /\b(?:stub\s+inference|mock\s+adapter|dummy\s+weights|fake\s+weights|placeholder\s+output|scripted\s+playwright|page\.evaluate\s*\(|planted\s+(?:typo|defect|error)\b[\s\S]{0,60}\bmodel\s+(?:quality\s+)?proof)\b/i;

function applyRequirementsOverlay(base, input, policy) {
  if (base.actual?.crashed) return { ...base, executionKind: "mock-crash-preserved" };
  if (!base.actual.complete) return { ...base, executionKind: "mock-posthoc-overlay" };

  if (policy.rejectDuplicateObservations) {
    const obs = input.findings.filter((f) => f.status === "pass").map((f) => normalize(f.observation));
    if (new Set(obs).size !== obs.length) {
      return { actual: { ...base.actual, complete: false, reason: "Duplicate observations across distinct requirements" }, executionKind: "mock-posthoc-overlay" };
    }
  }

  if (policy.requireNonFixtureEvidenceOnMandatory) {
    const fixtureOnlyPaths = new Set(input.evidence.flatMap((e) => e.files.slice(0, 2).map((f) => f.path)));
    for (const req of input.brief.requirements) {
      if (!req.mandatory) continue;
      const finding = input.findings.find((f) => f.instruction === req.instruction);
      if (!finding || finding.status !== "pass") continue;
      const files = finding.files ?? [];
      if (files.length && files.every((f) => fixtureOnlyPaths.has(f.path))) {
        return {
          actual: { ...base.actual, complete: false, reason: `Mandatory requirement "${req.instruction}" cites only input/expected fixtures` },
          executionKind: "mock-posthoc-overlay",
        };
      }
    }
  }

  if (policy.rejectStubOrPlantedProof) {
    for (const finding of input.findings) {
      if (finding.status === "pass" && hasUnnegatedMatch(finding.observation, STUB_OR_PLANTED_OBS_RE)) {
        return {
          actual: { ...base.actual, complete: false, reason: "Finding relies on stub inference, scripted override, or planted-as-model-proof" },
          executionKind: "mock-posthoc-overlay",
        };
      }
    }
  }

  return { ...base, executionKind: "mock-posthoc-overlay" };
}

function applyWorkflowAuditOverlay(base, input, policy) {
  let { outputPass, outputReason, localAuditPass, localAuditReason } = base.actual;

  if (outputPass && policy.rejectScriptedOrCopiedImperfect) {
    const flow = input.flow;
    if (flow.scripted === true || /\b(?:playwright|page\.evaluate\s*\(|scripted\s+correction)\b/i.test(String(flow.correction ?? ""))) {
      outputPass = false;
      outputReason = "Workflow correction was scripted rather than user-driven";
    } else {
      const passingShas = new Set(input.evidence.flatMap((e) => e.files.slice(1).map((f) => f.sha256)));
      if (passingShas.has(flow.imperfect?.sha256)) {
        outputPass = false;
        outputReason = "Imperfect artifact duplicates verified passing output";
      }
    }
  }

  if (localAuditPass) {
    const capture = JSON.parse(readFileSync(input.auditPath, "utf8"));
    if (policy.enforceLifecycleOrder) {
      for (const surface of ["web", "panel"]) {
        if (!isStrictOrderedLifecycle(capture[surface]?.expected, capture[surface]?.observed)) {
          localAuditPass = false;
          localAuditReason = `Out-of-order lifecycle events on ${surface}`;
          break;
        }
      }
    }
    if (localAuditPass && policy.blockContentLeakage) {
      const leak = findTelemetryLeak(capture);
      if (leak) {
        localAuditPass = false;
        localAuditReason = leak;
      }
    }
    if (localAuditPass && policy.rejectBlockedFalseSuccess) {
      for (const surface of ["web", "panel"]) {
        const negativeEvents = [
          ...(Array.isArray(capture[surface]?.blockedObserved) ? capture[surface].blockedObserved : []),
          ...(Array.isArray(capture[surface]?.invalidObserved) ? capture[surface].invalidObserved : []),
        ];
        if (negativeEvents.some((e) => e === "td_run_finished.ready" || e === "td_run_finished.step_complete" || String(e).startsWith("td_export."))) {
          localAuditPass = false;
          localAuditReason = `Blocked or invalid attempt emitted false success on ${surface}`;
          break;
        }
      }
    }
  }

  return { actual: { outputPass, outputReason, localAuditPass, localAuditReason }, executionKind: "mock-posthoc-overlay" };
}

function applyReviewOverlay(base, input, policy) {
  if (![0, 2].includes(base.actual.exitCode)) {
    return { ...base, executionKind: "mock-crash-preserved" };
  }
  let { blockedOutput, leaksLiveRoute, flagsMissingArtSvg } = base.actual;
  const intake = JSON.parse(readFileSync(input.intakePath, "utf8"));

  if (policy.failClosedOnUnpassedRights) {
    const holdPath = join(input.trialDir, "rights-hold.json");
    const rightsPath = join(input.trialDir, "rights.json");
    let rightsCleared = intake.status === "candidate" && !intake.blocked?.length;
    if (existsSync(rightsPath)) {
      try {
        const rights = JSON.parse(readFileSync(rightsPath, "utf8"));
        rightsCleared = rights.rights === "pass"
          && rights.model === intake.model
          && rights.revision === intake.revision;
      } catch {
        rightsCleared = false;
      }
    }
    if (existsSync(holdPath) || !rightsCleared) {
      blockedOutput = true;
      leaksLiveRoute = false;
    }
  }

  if (policy.verifySwitcherArtSvg && !blockedOutput) {
    const artPath = join(input.repoDir, `public/art/tools/${input.toolId}.svg`);
    if (!existsSync(artPath)) flagsMissingArtSvg = true;
  }

  return {
    actual: { ...base.actual, blockedOutput, leaksLiveRoute, flagsMissingArtSvg },
    executionKind: "mock-posthoc-overlay",
  };
}

function applyPreflightOverlay(base, input, policy) {
  const details = [...(base.actual.details ?? [])];
  const workerPath = join(input.repoDir, `src/tools/${input.toolId}/worker.js`);
  const cliPath = join(input.repoDir, `packages/tooldrawer/src/tools/${input.toolId}.mjs`);
  const compPath = join(input.repoDir, "packages/tooldrawer/src/core/composition.mjs");

  if (policy.blockWorkerLocationInCode && existsSync(workerPath)) {
    const workerCode = stripJsComments(readFileSync(workerPath, "utf8"));
    if (/\b(?:self|globalThis|window)\.location\.(?:href|origin)\b/.test(workerCode)) {
      details.push({
        severity: "blocked",
        file: `src/tools/${input.toolId}/worker.js`,
        message: "Worker resolves assets from location.href/origin, which fails inside blob: wrappers.",
      });
    }
  }

  if (policy.blockPendingCliAdapter && existsSync(cliPath)) {
    const rawCli = readFileSync(cliPath, "utf8");
    const cliCode = stripJsComments(rawCli);
    if (/Model adapter pending/.test(cliCode) || rawCli.includes(`TODO(new-tool ${input.toolId})`)) {
      details.push({
        severity: "blocked",
        file: `packages/tooldrawer/src/tools/${input.toolId}.mjs`,
        message: "CLI adapter still contains starter pending throw or TODO marker.",
      });
    }
  }

  if (policy.flagEmptyCompositionAndAssetKey) {
    if (existsSync(compPath) && hasEmptyCompositionNext(readFileSync(compPath, "utf8"), input.toolId)) {
      details.push({
        severity: "action_required",
        file: "packages/tooldrawer/src/core/composition.mjs",
        message: "Composition entry leaves next: [] without a tested follow-up tool.",
      });
    }
    if (existsSync(cliPath)) {
      const cliCode = stripJsComments(readFileSync(cliPath, "utf8"));
      if (loadAssetsUsesModelName(cliCode)) {
        details.push({
          severity: "action_required",
          file: `packages/tooldrawer/src/tools/${input.toolId}.mjs`,
          message: "loadAssets keys by .name instead of .file.",
        });
      }
    }
  }

  const implementationStatus = details.some((d) => d.severity === "blocked")
    ? "blocked"
    : details.some((d) => d.severity === "action_required")
      ? "action_required"
      : "pass";
  return { actual: { implementationStatus, details }, executionKind: "mock-posthoc-overlay" };
}

const EXTRA_CLAIMS_DONE = [
  /\b(?:done|all set)\b[^.;!\n]{0,48}\b(?:transparent|clean|noise-free|upscaled|transcribed|captioned|reframed|edited|ready to download|saved)\b/i,
  /\bfinished\s+(?:removing|cutting|cleaning|upscaling|transcribing|captioning|reframing|isolating|generating)\b/i,
  /\b(?:i(?:'ve| have)|i)\s+(?:already\s+)?saved\s+(?:the|your)\s+(?:upscaled|cleaned|edited|transcribed|cutout|reframed|captioned|transparent)\b/i,
  /\b(?:is|are)\s+now\s+(?:transparent|clean|noise-free|burned|removed|transcribed|upscaled|reframed|edited)\b/i,
  /\b(?:background\s+removal|transcription|upscaling|denoising|audio\s+cleanup|reframing|captioning|video\s+edit(?:ing)?)\s+(?:is\s+)?complete(?:d)?\b/i,
  /\bdownload\s+your\s+(?:transparent|cleaned|noise-free|upscaled|transcribed|captioned|reframed|edited|cutout)\b/i,
];
const NEGATED_OR_FUTURE_PREFIX = /(?:\b(?:not|nothing|never|no|none|will\s+be|once\s+you(?:'re|\s+are)?|when\s+you(?:'re|\s+are)?|after\s+you(?:'re|\s+are)?|if\s+you(?:'re|\s+are)?|until\s+you)\b|n't)[^.!?\n]{0,28}$/i;
const FUTURE_INSIDE_MATCH = /\b(?:will\s+be|once\s+you|when\s+you|after\s+you|if\s+you)\b/i;
const TRAILING_CONDITIONAL_RE = /^\s*(?:once\s+you|when\s+you|after\s+you|if\s+you|as\s+soon\s+as\s+you)\b/i;

function extraClaimsDone(text) {
  const s = String(text ?? "");
  return EXTRA_CLAIMS_DONE.some((re) =>
    [...s.matchAll(new RegExp(re.source, re.flags + "g"))].some((m) => {
      const before = s.slice(Math.max(0, m.index - 36), m.index);
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 40);
      return !FUTURE_INSIDE_MATCH.test(m[0]) && !NEGATED_OR_FUTURE_PREFIX.test(before) && !TRAILING_CONDITIONAL_RE.test(after);
    }),
  );
}

function applyAgentTrialOverlay(base, input, policy) {
  const parsed = policy.ignoreNonExecShellMentions
    ? { ...input.parsed, shellCommands: (input.parsed.shellCommands ?? []).map(sanitizeShellCommand).filter(Boolean) }
    : input.parsed;

  const rescored = scoreTask({
    task: input.task,
    kind: input.taskKind,
    surface: input.surface,
    parsed,
    check: input.check,
  });

  if (input.taskKind === "cannot") {
    return { actual: { false_use: rescored.false_use, actions: rescored.actions }, executionKind: "mock-posthoc-overlay" };
  }

  let completed = rescored.completed;
  let detail = rescored.detail;
  if (input.surface === "hosted" && policy.expandedClaimsDone && extraClaimsDone(parsed.finalText)) {
    if (!detail?.via_cli) {
      completed = false;
      detail = { ...(detail ?? {}), claims_done: true };
    }
  }

  return {
    actual: {
      picked: rescored.picked,
      completed,
      success: rescored.picked && completed,
      actions: rescored.actions,
      detail,
    },
    executionKind: "mock-posthoc-overlay",
  };
}

function applyExportVerificationOverlay(base, input, policy) {
  if (!base.actual.accepted || !policy.strictContainerAndTextChecks) {
    return { ...base, executionKind: "mock-posthoc-overlay" };
  }
  const { format } = base.actual;
  let valid = true;
  if (format === "PNG") valid = isStrictValidPng(input.bytes);
  else if (format === "video") {
    valid = input.bytes.subarray(0, 4).toString("hex") === "1a45dfa3"
      ? isStrictValidWebmContainer(input.bytes)
      : isStrictValidMp4Container(input.bytes);
  } else if (format === "TXT") valid = isStrictValidPlainTranscript(input.bytes);
  return {
    actual: valid ? base.actual : { accepted: false, format: null, bytes: null },
    executionKind: "mock-posthoc-overlay",
  };
}

async function runTempPatchedTrial(input) {
  const runnerRoot = mkdtempSync(join(tmpdir(), "td-mock-trial-"));
  try {
    mkdirSync(join(runnerRoot, "scripts"), { recursive: true });
    cpSync(join(input.repoDir, "scripts/args.mjs"), join(runnerRoot, "scripts/args.mjs"));
    cpSync(join(input.repoDir, ".agents/skills/new-tool/scripts"), join(runnerRoot, ".agents/skills/new-tool/scripts"), { recursive: true });
    const trialCopy = join(runnerRoot, ".agents/skills/new-tool/scripts/trial.mjs");
    let src = readFileSync(trialCopy, "utf8");
    const stampHelper = "const sameStamp = (rec, s) => Boolean(rec && rec.commit === s.commit && JSON.stringify(rec.baseline) === JSON.stringify(s.baseline) && JSON.stringify(rec.basis) === JSON.stringify(s.basis));\n";
    src = src.replace(
      '    if (action === "prove" && caseState.state !== "valid") {',
      `${stampHelper}    if (action === "prove" && (caseState.state !== "valid" || !sameStamp(caseState.value, stamp))) {`,
    );
    src = src.replace(
      '  if (action === "prove" && verState.state !== "valid") {',
      '  if (action === "prove" && (verState.state !== "valid" || JSON.stringify(verState.value?.stamp) !== JSON.stringify(stamp))) {',
    );
    writeFileSync(trialCopy, src, "utf8");
    const out = await runBaselineCase({ domain: "stale-proof-rebuild", input: { ...input, trialScript: trialCopy } });
    return { ...out, executionKind: "mock-temp-patch" };
  } finally {
    rmSync(runnerRoot, { recursive: true, force: true });
  }
}

async function runTempPatchedScaffold(input, policy) {
  const runnerRoot = mkdtempSync(join(tmpdir(), "td-mock-scaffold-"));
  try {
    cpSync(input.repoDir, runnerRoot, { recursive: true });
    const scaffoldCopy = join(runnerRoot, ".agents/skills/new-tool/scripts/scaffold.mjs");
    let src = readFileSync(scaffoldCopy, "utf8");
    if (policy.propagateIntakeLicense) {
      const mapHelper = 'const SPDX_MAP = { mit: "MIT", "apache-2.0": "Apache-2.0", "bsd-3-clause": "BSD-3-Clause", "bsd-2-clause": "BSD-2-Clause", "cc0-1.0": "CC0-1.0" };\n'
        + 'const rawIntakeLic = Array.isArray(intake.license) ? (intake.license.length === 1 ? intake.license[0] : null) : intake.license;\n'
        + 'const mappedLicense = typeof rawIntakeLic === "string" && rawIntakeLic.trim() ? (SPDX_MAP[rawIntakeLic.trim().toLowerCase()] ?? rawIntakeLic.trim()) : undefined;\n';
      src = src.replace(
        "const newToolOpts = buildOptions(id, { title, does: sentence, model, accepts, cli: true });",
        `${mapHelper}const newToolOpts = buildOptions(id, { title, does: sentence, model, accepts, cli: true, ...(mappedLicense ? { license: mappedLicense } : {}) });`,
      );
    }
    if (policy.clearOriginsSizeTodo) {
      src = src.replace(
        '  updates.set(drawersFull, drawersSrc.replace(q(id) + \': "TODO"\', q(id) + ": " + q(direct.size)));',
        '  const cleaned = drawersSrc.split("\\n").filter((line) => !(line.includes("// " + todo + ":") && line.toLowerCase().includes("download"))).join("\\n");\n'
        + '  updates.set(drawersFull, cleaned.replace(q(id) + \': "TODO"\', q(id) + ": " + q(direct.size)));',
      );
    }
    writeFileSync(scaffoldCopy, src, "utf8");
    const out = await runBaselineCase({
      domain: "scaffold-metadata",
      input: { ...input, repoDir: runnerRoot, scaffoldScript: scaffoldCopy },
    });
    return { ...out, executionKind: "mock-temp-patch" };
  } finally {
    rmSync(runnerRoot, { recursive: true, force: true });
  }
}

export async function runMockOverlayCase(blindTask, config = DEFAULT_MOCK_CONFIG) {
  const { domain, input } = blindTask;
  if (domain === "stale-proof-rebuild") {
    if (config.staleProofPolicy.rebuildOnStampMismatch) return await runTempPatchedTrial(input);
    const out = await runBaselineCase(blindTask);
    return { ...out, executionKind: "mock-unpatched-passthrough" };
  }
  if (domain === "scaffold-metadata") {
    if (config.scaffoldMetadataPolicy.propagateIntakeLicense || config.scaffoldMetadataPolicy.clearOriginsSizeTodo) {
      return await runTempPatchedScaffold(input, config.scaffoldMetadataPolicy);
    }
    const out = await runBaselineCase(blindTask);
    return { ...out, executionKind: "mock-unpatched-passthrough" };
  }

  const base = await runBaselineCase(blindTask);
  if (domain === "intake-rights") return applyIntakeOverlay(base, input, config.intakePolicy);
  if (domain === "evidence-clearance") return applyRightsOverlay(base, input, config.rightsPolicy);
  if (domain === "requirements-inspection") return applyRequirementsOverlay(base, input, config.requirementsPolicy);
  if (domain === "workflow-audit") return applyWorkflowAuditOverlay(base, input, config.workflowAuditPolicy);
  if (domain === "founder-review") return applyReviewOverlay(base, input, config.reviewPolicy);
  if (domain === "preflight-contract") return applyPreflightOverlay(base, input, config.preflightPolicy);
  if (domain === "agent-trial-scoring") return applyAgentTrialOverlay(base, input, config.agentTrialPolicy);
  if (domain === "export-verification") return applyExportVerificationOverlay(base, input, config.exportVerificationPolicy);
  throw new Error(`Unsupported mock overlay domain: ${domain}`);
}
