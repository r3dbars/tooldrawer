import { founder } from "./founder.mjs";
import { checkWorkflowProvenance, inspectCandidateCode, inspectCpuEvidence } from "./model-proof.mjs";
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
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
const shrink = join(trialDir, "shrink.json");
let compression = "pending";
if (existsSync(shrink)) {
  const report = readJsonOptional(shrink);
  if (!report) {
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

const proofBlockers = [];
if (existsSync(`src/tools/${id}.js`) || existsSync(`packages/tooldrawer/src/tools/${id}.mjs`)) {
  proofBlockers.push(...inspectCandidateCode(process.cwd(), id));
}
const checks = readJsonOptional(join(trialDir, "checks.json"));
const rights = readJsonOptional(join(trialDir, "rights.json"));
if (checks) {
  const run = typeof checks.cpuEvidence === "string" ? readJsonOptional(checks.cpuEvidence) : null;
  proofBlockers.push(...inspectCpuEvidence({ intake, rights, checks, run }));
}
const flow = readJsonOptional(join(trialDir, "workflow.json"));
if (flow) {
  const flowErr = checkWorkflowProvenance(flow);
  if (flowErr) proofBlockers.push(flowErr);
}
const uniqueBlockers = [...new Set(proofBlockers)];

console.log(`# ${id} review

Result and reopened export — pending
Local /${id}?td_probe=audit and private phone URL with expiry — unverified

${founder(id)}

## Evidence
${model}@${revision} (${source}) — ${status}
${detailLines.join("\n")}
Shrink — ${compression}
Unfinished files — ${[...unfinished].join(", ") || "no markers detected (not proof)"}
Proof blockers — ${uniqueBlockers.length ? uniqueBlockers.join("; ") : "none detected here (not proof — run trial.mjs review)"}

Record commit, device, counts including skips, limitations and evidence path for each.
${["License and dependency review", "Cold/warm CPU quality and fallback", "Web", "Hosted panel simulation",
  "Signed-in host", "Physical phone", "CLI", "Local MCP", "Batch resume", "Composition", "Discovery",
  "Tests", "Audit events and adoption exclusion", "Human review"].map(row => "- " + row + " — unverified").join("\n")}`);
