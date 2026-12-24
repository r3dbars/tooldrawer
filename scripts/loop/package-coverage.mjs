// Match saved verifier reports without putting names, paths or machine details in scores.
// Used by score:collect and release:status. No extra metrics enter the performance gate.
import { createHash } from "node:crypto";
import { canonical } from "./history.mjs";

const digest = value => createHash("sha256").update(canonical(value)).digest("hex");
const sha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

// Bind all rows, including timings, to one complete run even after storage reorders them.
function runDigest(rows) {
  return digest(rows.map(row => {
    const env = { ...row.env };
    delete env.packageRun;
    return canonical({ ...row, env });
  }).sort());
}

export function recordPackageCoverage(report, rows) {
  const { git, environment, options, package: pkg, checks, omittedModels } = report;
  const quick = options?.["skip-models"];
  if (report.result !== "pass" || !report.finishedAt || git?.dirty !== false ||
      !/^[a-f0-9]{40}$/.test(git.commit) || rows.some(r => r.commit !== git.commit || r.dirty) ||
      typeof quick !== "boolean" || !sha256(pkg?.tarballSha256) || !pkg.name || !pkg.version ||
      !["platform", "arch", "node", "osRelease", "cpuModel", "cpus", "memoryGb"].every(k => environment[k]) ||
      typeof environment.ci !== "boolean" || !report.perf.length) return;

  const cases = new Set();
  const add = (phase, name) => {
    if (!phase || typeof name !== "string" || !name) return false;
    const key = JSON.stringify([phase, name]);
    if (cases.has(key)) return false;
    cases.add(key);
    return true;
  };
  let downloads = false;
  for (const { phase, name, status, reason } of checks) {
    if (status === "pass") {
      if (!add(phase, name)) return;
      continue;
    }
    if (!quick || status !== "skip" || reason !== "--skip-models") return;
    if (phase === "models" && name === "model downloads") {
      if (downloads || !Array.isArray(omittedModels) || !omittedModels.length ||
          !omittedModels.every(model => add("models", model))) return;
      downloads = true;
    } else {
      const kind = phase === "tools" ? "CLI" : phase === "mcp" ? "MCP" : null;
      if (!kind || typeof name !== "string" || !name.endsWith(" " + kind + " scenario") ||
          !add(phase, name.replace(/ scenario$/, " output is correct"))) return;
    }
  }
  if (quick !== downloads) return;
  const coverage = digest([git.commit, pkg.name, pkg.version, pkg.tarballSha256, environment, [...cases].sort()]);
  for (const r of rows) r.env.packageCoverage = coverage;
  const run = runDigest(rows);
  for (const r of rows) r.env.packageRun = run;
}

export function coveredByFull(quick, full) {
  const key = quick[0]?.env.packageCoverage;
  if (!sha256(key)) return false;
  for (const [mode, rows] of [["quick", quick], ["full", full]]) {
    if (!rows.length) return false;
    const run = runDigest(rows);
    if (rows.some(r => r.commit !== quick[0].commit || r.source !== quick[0].source ||
        r.env.host !== quick[0].env.host || r.run_id !== mode || r.env.packageCoverage !== key || r.env.packageRun !== run ||
        r.dirty || r.verdict === "skip" || r.verdict === "fail")) return false;
  }
  return true;
}
