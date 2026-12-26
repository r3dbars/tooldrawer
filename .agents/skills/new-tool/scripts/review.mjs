import { clearRights, describeHold, rightsHolds, validIntake } from "./evidence.mjs";
import { rightsHoldPath } from "./rights-hold.mjs";
import { founder } from "./founder.mjs";
import { checkWorkflowProvenance, inspectCandidateCode, inspectCpuEvidence } from "./model-proof.mjs";
import { hasBadFindingProvenance, isEditRequirement } from "./requirements.mjs";
import { inspectAudit } from "./workflow.mjs";
// Print a private review worksheet. node review.mjs intake.json id [--blocked]
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";

const [file, id, ...extra] = process.argv.slice(2);
if (file === "--help") { console.log("node review.mjs intake.json id [--blocked]"); process.exit(0); }
if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id ?? "") || extra.length > 1 || (extra.length && extra[0] !== "--blocked")) throw Error("Expected intake.json and tool id");
let intake;
try {
  intake = JSON.parse(readFileSync(file, "utf8"));
} catch {
  throw Error("Corrupt or unreadable intake file: " + file);
}
if (!intake || typeof intake !== "object" || Array.isArray(intake)) {
  throw Error("Corrupt or unreadable intake file: " + file);
}
function formatIntakeFindings({ findings, blocked = [], review = [] }) {
  const blockedList = Array.isArray(blocked) ? blocked : [];
  const reviewList = Array.isArray(review) ? review : [];
  const sections = [
    ["explicitUseRestrictions", "Explicit use restrictions"],
    ["unresolvedEvidence", "Unresolved evidence"],
    ["missingFiles", "Missing files"],
    ["unclearTrainingTerms", "Unclear training terms"],
  ];
  if (!findings || typeof findings !== "object" || Array.isArray(findings)) return [...blockedList, ...reviewList];
  const lines = [];
  const listed = new Set();
  for (const [key, title] of sections) {
    const items = Array.isArray(findings[key]) ? findings[key] : [];
    const formatted = [];
    for (const item of items) {
      const msg = typeof item === "string" ? item : typeof item?.message === "string" ? item.message : null;
      if (!msg) continue;
      const sev = typeof item === "object" && item?.severity ? `[${item.severity}] ` : "";
      const detail = typeof item === "object" && typeof item?.evidence === "string" && item.evidence && !msg.includes(item.evidence)
        ? ` (${item.evidence})`
        : "";
      listed.add(msg);
      formatted.push(`- ${sev}${msg}${detail}`);
    }
    if (formatted.length) lines.push(`${title}:`, ...formatted);
  }
  const extraLines = [...blockedList, ...reviewList].filter(msg => !listed.has(msg));
  if (extraLines.length) {
    lines.push("Other intake flags:");
    for (const msg of extraLines) lines.push(`- ${msg}`);
  }
  return lines;
}

const { model, revision, status, source } = intake;
const blocked = Array.isArray(intake.blocked) ? intake.blocked : [];
const detailLines = formatIntakeFindings(intake);
if (status === "blocked" || blocked.length || extra[0] === "--blocked") {
  console.log([`# ${id} intake blocked`, `${model}@${revision} (${source})`, ...detailLines,
    "Record the stopping point, evidence, steps not run and what would unblock the trial.",
    "No preview or export verified."].join("\n"));
  process.exit(0);
}
const trialDir = dirname(file);
const readJsonOptional = (p) => {
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};
const screeningBlockers = [];
if (existsSync(`src/tools/${id}.js`) || existsSync(`packages/tooldrawer/src/tools/${id}.mjs`)) {
  screeningBlockers.push(...inspectCandidateCode(process.cwd(), id));
}
const holdPath = rightsHoldPath(file);
const rightsHold = holdPath && readJsonOptional(holdPath);
const rights = readJsonOptional(join(trialDir, "rights.json"));
const checks = readJsonOptional(join(trialDir, "checks.json"));
if (checks && !Array.isArray(checks)) {
  const run = typeof checks.cpuEvidence === "string" ? readJsonOptional(checks.cpuEvidence) : null;
  screeningBlockers.push(...inspectCpuEvidence({ intake, rights: Array.isArray(rights) ? null : rights, checks, run }));
}
const flow = readJsonOptional(join(trialDir, "workflow.json"));
if (flow && !Array.isArray(flow)) {
  const flowErr = checkWorkflowProvenance(flow);
  if (flowErr) screeningBlockers.push(flowErr);
  if (flow.audit) {
    try {
      inspectAudit(flow.audit, id, flow.commit, [], flow);
    } catch {
      screeningBlockers.push("Invalid or stale local audit capture. Check the event sequence and remove private content.");
    }
  }
}
const findings = readJsonOptional(join(trialDir, "findings.json"));
if (Array.isArray(findings)) {
  for (const f of findings) {
    const requirement = rights?.brief?.requirements?.find?.(r => r.instruction === f?.instruction);
    if (f?.status === "pass" && hasBadFindingProvenance(f, { isEditReq: isEditRequirement(requirement) })) {
      screeningBlockers.push(`Findings provenance blocker for "${f.instruction ?? "unknown"}"`);
    }
  }
}
const uniqueBlockers = [...new Set(screeningBlockers)];
const rightsPassed = Boolean(
  rights && !Array.isArray(rights) && rights.rights === "pass" && rights.model === model && rights.revision === revision,
);
// Read again here, because "rights": "pass" is written by the agent under review.
const readFile = path => { try { return typeof path === "string" ? readFileSync(path, "utf8") : undefined; } catch { return undefined; } };
let licenseReport = null;
try { licenseReport = JSON.parse(readFile(rights?.licenseEvidence) ?? "null"); } catch { /* reported below */ }
const licenseText = readFile(licenseReport?.file);
const holds = rightsHolds(intake, licenseReport, licenseText);
// The clearance checks run here too, so the sheet and the trial agree.
const linked = rightsPassed && Object.hasOwn(rights, "licenseEvidence");
let rightsProblem = "";
if (!validIntake(intake)) rightsProblem = "Intake is incomplete or contradicts its findings";
else if (status === "review" && !linked) rightsProblem = "Review flags require a linked license report with a finding for each flag";
else if (linked) {
  try { clearRights(intake, rights); } catch (error) {
    if (!String(error.message).startsWith("Human hold")) rightsProblem = String(error.message).split("\n")[0];
  }
}
const holdLines = holds.length ? ["Rights decisions for a person (component, license, evidence):",
  ...holds.map((hold) => `- OPEN ${describeHold(hold)}`),
  "Check each one outside this workflow. An approval written in the trial files does not count."] : [];
if (rightsProblem) holdLines.unshift(`License report does not pass: ${rightsProblem}`);
const rightsUnpassed = Boolean(rightsProblem) || holds.length > 0 || Boolean(holdPath) || (existsSync(join(trialDir, "rights.json")) && !rightsPassed) || (status === "review" && !rightsPassed);
if (rightsUnpassed) {
  const holdReason = typeof rightsHold?.reason === "string" && rightsHold.reason.trim()
    ? `Rights hold — ${rightsHold.reason.trim()}`
    : holdPath
      ? "Rights hold file present in trial directory"
      : holds.length ? "Rights hold — a person has to decide on the licenses below"
      : rightsProblem ? "Rights hold — the license report does not support a pass"
      : "Rights clearance not passed or mismatched (missing, unpassed, or wrong-model rights.json)";
  console.log([
    `# ${id} review blocked`,
    `${model}@${revision} (${source})`,
    holdReason,
    ...holdLines,
    ...detailLines,
    ...(uniqueBlockers.length ? [`Static screening blockers — ${uniqueBlockers.join("; ")}`] : []),
    "Record the stopping point, evidence, steps not run and what would unblock the trial.",
    "No preview or export verified.",
  ].join("\n"));
  process.exit(2);
}
const shrink = join(trialDir, "shrink.json");
let compression = "pending";
if (existsSync(shrink)) {
  const report = readJsonOptional(shrink);
  if (!report || Array.isArray(report)) {
    compression = "incomplete (corrupt or truncated " + shrink + "; rerun shrink-model)";
  } else {
    const verdict = report.status ?? report.verdict;
    compression = (report.repo ?? report.model) !== model || report.revision !== revision ? "blocked (identity mismatch)"
      : ["pass", "review", "blocked"].includes(verdict) ? verdict + " (verify evidence in " + shrink + ")" : "unknown verdict";
  }
}
const scan = spawnSync("git", ["grep", "--untracked", "-lF", "TODO(new-tool " + id + ")", "--",
  "packages/tooldrawer/src", "tests", "src", "scripts", "art", "public"], { encoding: "utf8" });
if (![0, 1].includes(scan.status)) throw Error(scan.stderr);
const unfinished = new Set(scan.stdout.trim().split("\n").filter(Boolean));
for (const rel of [
  `src/tools/${id}.js`,
  `src/tools/${id}/worker.js`,
  `packages/tooldrawer/src/tools/${id}.mjs`,
  `tests/qa/${id}.spec.mjs`,
]) {
  if (existsSync(rel) && /Model adapter pending|Placeholder result for/.test(readFileSync(rel, "utf8"))) {
    unfinished.add(rel);
  }
}
// The founder opens a page that shows this artwork, so it matters from the moment
// a CPU-qualified prototype exists, even when the panel itself is still missing.
const hasPrototype = Boolean(checks) || existsSync(`src/tools/${id}.js`) || existsSync(`packages/tooldrawer/src/tools/${id}.mjs`);
if (hasPrototype && !existsSync(`public/art/tools/${id}.svg`)) {
  uniqueBlockers.push(`Missing switcher artwork public/art/tools/${id}.svg`);
}
console.log(`# ${id} review${uniqueBlockers.length ? " [BLOCKED — static screening]" : ""}

${linked ? "" : "Rights unverified — no linked license report. This worksheet cannot clear rights.\n"}Result and reopened export — pending
${uniqueBlockers.length ? "Preview route — BLOCKED by static screening (resolve blockers before founder review)" : `Local /${id}?td_probe=audit and private phone URL with expiry — unverified`}

${founder(id)}

## Evidence
${model}@${revision} (${source}) — ${status}
${detailLines.join("\n")}
Shrink — ${compression}
Unfinished files — ${[...unfinished].join(", ") || "no markers detected (not proof)"}
Static screening blockers — ${uniqueBlockers.length ? uniqueBlockers.join("; ") : "none detected (static screening only — does not prove model inference)"}

Record commit, device, counts including skips, limitations and evidence path for each.
${["License and dependency review", "Cold/warm CPU quality and fallback", "Web", "Hosted panel simulation",
  "Signed-in host", "Physical phone", "CLI", "Local MCP", "Batch resume", "Composition", "Discovery",
  "Tests", "Audit events and adoption exclusion", "Human review"].map(row => "- " + row + " — unverified").join("\n")}`);
