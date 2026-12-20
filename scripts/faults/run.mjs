// npm run faults [-- --only fault_a,fault_b] [--json]
//
// Inject every fault in scripts/faults/catalog.mjs through the real code, pull the telemetry in
// the shapes telemetry:pull writes, and check that the agent report names each fault, its cohort
// and its stage, and nothing else. Writes dist/faults/matrix.json and score records
// (check fault-diagnosis: traced_rate, threshold 1, and false_causes, threshold 0) to
// dist/scores. Exits 1 when any fault is not traced. Offline: no credentials, no network.
import { mkdirSync, writeFileSync } from "node:fs";
import { runSuite } from "./suite.mjs";
import { score, appendScores } from "../loop/contracts.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--only");
const only = at >= 0 ? (args[at + 1] ?? "").split(",").filter(Boolean) : [];
if (at >= 0 && !only.length) { console.error("Usage: npm run faults -- [--only fault_a,fault_b] [--json]"); process.exit(2); }

const m = await runSuite({ only });
mkdirSync("dist/faults", { recursive: true });
writeFileSync("dist/faults/matrix.json", JSON.stringify(m, null, 2) + "\n");
const falseCauses = m.matrix.reduce((n, r) => n + r.false_causes.length, 0) + m.control.causes.length;
const file = appendScores([
  score({ check: "fault-diagnosis", metric: "traced_rate", value: m.traced_rate, unit: "ratio", better: "higher",
    threshold: { op: ">=", value: 1 }, n: m.faults }),
  score({ check: "fault-diagnosis", metric: "false_causes", value: falseCauses, unit: "count", better: "lower",
    threshold: { op: "<=", value: 0 }, n: m.faults + 1 }),
]);
if (args.includes("--json")) console.log(JSON.stringify(m, null, 2));
else {
  for (const r of m.matrix) {
    const who = Object.entries(r.named?.cohort ?? {}).map(([k, v]) => k + "=" + v).join(" ") || "all traffic";
    console.log(`${r.traced ? "traced" : "MISSED"}  ${r.fault.padEnd(26)} ${r.injection.method.padEnd(7)} stage ${String(r.named?.stage).padEnd(13)} ` +
      `${(r.named?.sources ?? []).join("+").padEnd(13)} ${who}${r.false_causes.length ? "  false: " + r.false_causes.join(",") : ""}`);
  }
  console.log(`\n${m.traced}/${m.faults} traced (${m.real_path} through the real code path), control causes: ${m.control.causes.length}, ` +
    `${m.elapsed_ms} ms\nMatrix: dist/faults/matrix.json  Scores: ${file}`);
}
process.exitCode = m.traced_rate === 1 && falseCauses === 0 ? 0 : 1;
