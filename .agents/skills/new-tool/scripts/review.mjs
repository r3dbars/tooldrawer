import { founder } from "./founder.mjs";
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
const { model, revision, status, blocked, review, source } = intake;
if (status === "blocked" || blocked.length || extra[0] === "--blocked") {
  console.log([`# ${id} intake blocked`, `${model}@${revision} (${source})`, ...blocked, ...review,
    "Record the stopping point, evidence, steps not run and what would unblock the trial.",
    "No preview or export verified."].join("\n"));
  process.exit(0);
}
const shrink = join(dirname(file), "shrink.json");
let compression = "pending";
if (existsSync(shrink)) {
  let report = null;
  try { report = JSON.parse(readFileSync(shrink, "utf8")); } catch {}
  if (!report || typeof report !== "object" || Array.isArray(report)) {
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
console.log(`# ${id} review

Result and reopened export — pending
Local /${id}?td_probe=audit and private phone URL with expiry — unverified

${founder(id)}

## Evidence
${model}@${revision} (${source}) — ${status}
${[...blocked, ...review].join("\n")}
Shrink — ${compression}
Unfinished files — ${scan.stdout.trim() || "no markers detected (not proof)"}

Record commit, device, counts including skips, limitations and evidence path for each.
${["License and dependency review", "Cold/warm CPU quality and fallback", "Web", "Hosted panel simulation",
  "Signed-in host", "Physical phone", "CLI", "Local MCP", "Batch resume", "Composition", "Discovery",
  "Tests", "Audit events and adoption exclusion", "Human review"].map(row => "- " + row + " — unverified").join("\n")}`);
