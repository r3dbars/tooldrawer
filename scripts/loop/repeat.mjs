#!/usr/bin/env node
// Run a gate N times in a row at one clean commit, so each of its score keys gets N repeated
// records for `npm run score -- noise build` (docs/agent-loop.md, "Noise"). Heavy gates belong in
// a heavy-job slot; run the whole repeat inside one slot.
//
//   npm run score:repeat -- <N> <gate> [-- extra args for the gate]
//   npm run score:repeat -- <N> -- <command ...>        any command that writes score records
//
// After each run it collects the gate's report with score:collect when the gate did not append
// records itself. At the end it saves the commit's scores to the durable store and prints how many
// repeats each key now has. It refuses a dirty tree, and fails if HEAD moved during the runs.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scoreKey, SCORES_DIR } from "./contracts.mjs";
import { withoutSkippedQa } from "./noise.mjs";
import { collect, store } from "./collect.mjs";
import { gitRunner, saveFromDist, storeDir } from "./history.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DISCOVERY_SETS = ["queries", "holdout", "holdout-v2", "adversarial-dev", "dev-2", "dev-3", "adversarial", "holdout-v3", "adversarial-v2"];

// Each gate: the commands one repeat runs, the checks its records use, and the score:collect kind
// that converts its report when the gate does not write records itself.
export const GATES = {
  "mcp-perf": { runs: [["node", "scripts/bench/mcp-perf.mjs"]], checks: ["mcp-perf"], collect: "mcp-perf" },
  "local-package": { runs: [["node", "scripts/verify-local-package.mjs", "--skip-models", "--perf", "warn"]], checks: ["local-package"], collect: "local-package" },
  // Every query set, as npm run check scores them (scripts/check.mjs, the discovery step).
  discovery: { runs: DISCOVERY_SETS.map(set => ["node", "tests/discovery-bench.mjs", "--check", "--quiet", "--set", set]), checks: ["discovery"] },
  // A fixed file set, so every repeat runs the same plan and the durations are comparable.
  "check-fast": { runs: [["node", "scripts/check-fast.mjs", "--files", "scripts/loop/score-cli.mjs"]], checks: ["check-fast"] },
  check: { runs: [["node", "scripts/check.mjs"]], checks: ["check"] },
  // One voice loop also writes check, voice-qa, voice-gate and qa.<flow> records for the voice specs.
  "voice-loop": { runs: [["node", "scripts/voice/loop.mjs"]], checks: ["voice-loop"] },
  // Pass the spec after --, for example: npm run score:repeat -- 5 qa -- tests/qa/e2e-data.spec.mjs
  qa: { runs: [["node", "scripts/qa/run.mjs"]], checks: ["qa.*"] },
};

const fits = (checks, c) => checks.some(p => p.endsWith("*") ? c.startsWith(p.slice(0, -1)) : c === p);

export function countRecords(file, checks) {
  if (!existsSync(file)) return 0;
  return readFileSync(file, "utf8").split("\n").filter(Boolean).filter(l => !checks || fits(checks, JSON.parse(l).check)).length;
}

// How many non-null repeats each key has in one commit's file, for the given checks.
export function repeatCounts(file, checks) {
  const out = new Map();
  if (!existsSync(file)) return out;
  const records = readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  for (const r of withoutSkippedQa(records)) {
    if (r.dirty || r.value === null || (checks && !fits(checks, r.check))) continue;
    out.set(scoreKey(r), (out.get(scoreKey(r)) ?? 0) + 1);
  }
  return out;
}

export function parseRepeat(argv) {
  const dash = argv.indexOf("--");
  const head = dash < 0 ? argv : argv.slice(0, dash), extra = dash < 0 ? [] : argv.slice(dash + 1);
  const n = Number(head[0]);
  if (!Number.isInteger(n) || n < 2 || n > 20) throw Error("The repeat count must be a whole number from 2 to 20.");
  const gate = head[1];
  if (head.length > 2) throw Error("Put extra arguments after --.");
  if (!gate) {
    if (!extra.length) throw Error("Name a gate or give a command after --.");
    return { n, gate: null, runs: [extra], checks: null, collect: null };
  }
  const g = GATES[gate];
  if (!g) throw Error(`Unknown gate ${gate}. Use ${Object.keys(GATES).join(", ")}, or -- <command>.`);
  return { n, gate, runs: g.runs.map((r, i) => i === g.runs.length - 1 ? [...r, ...extra] : r), checks: g.checks, collect: g.collect ?? null };
}

const USAGE = `usage: npm run score:repeat -- <N> <${Object.keys(GATES).join("|")}> [-- extra args]
       npm run score:repeat -- <N> -- <command ...>`;

export function main(argv = process.argv.slice(2), { git = gitRunner(ROOT), run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", env: process.env }).status ?? 1,
  dist = join(ROOT, SCORES_DIR), store: storePath = storeDir(), log = console.log, error = console.error } = {}) {
  let plan;
  try { plan = parseRepeat(argv); } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  if (git("status", "--porcelain", "--untracked-files=no")) { error("The tree has uncommitted changes. Noise is measured at a clean commit only; commit or set them aside first."); return 2; }
  const head = git("rev-parse", "HEAD"), file = join(dist, head + ".jsonl");
  let failed = 0;
  for (let i = 1; i <= plan.n; i++) {
    log(`Repeat ${i} of ${plan.n} at ${head.slice(0, 7)}`);
    const before = countRecords(file, plan.checks);
    for (const [cmd, ...args] of plan.runs) if (run(cmd, args) !== 0) failed++;
    if (plan.collect && countRecords(file, plan.checks) === before) {
      const r = collect(plan.collect, [], { commit: head });
      store(r.records.filter(x => x.commit === head), { dir: dist });
      for (const e of r.errors) error(`score:collect ${plan.collect}: ${e.file}: ${e.message}`);
    }
    const added = countRecords(file, plan.checks) - before;
    log(`Repeat ${i}: ${added} score${added === 1 ? "" : "s"} recorded.`);
    if (!added) { error(`Repeat ${i} recorded no scores; stopping.`); return 1; }
  }
  if (git("rev-parse", "HEAD") !== head) { error("HEAD moved during the repeats; the records span two commits. Run again."); return 1; }
  const saved = saveFromDist(head, { dist, store: storePath });
  const counts = [...repeatCounts(file, plan.checks).values()];
  const enough = counts.filter(c => c >= 5).length;
  log(`Saved ${saved.added} new records to ${storePath}. ${enough} of ${counts.length} keys at ${head.slice(0, 7)} have 5+ repeats. Next: npm run score -- noise build`);
  if (failed) log(`${failed} run${failed === 1 ? "" : "s"} exited non-zero; their records still count as measurements (a fail is a value too).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
