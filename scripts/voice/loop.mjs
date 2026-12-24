// One clean local candidate, one run directory. Serial phases keep model benchmarks isolated.
// Each phase is scored (voice-loop records, scripts/loop/gate-scores.mjs), pass or fail.
import { execFileSync } from "node:child_process";
import { readArgs } from "../args.mjs";
import { stepRunner, writeGateScores } from "../loop/gate-scores.mjs";
readArgs("qa:voice:loop", `Usage: npm run qa:voice:loop

Proves Text to Speech on one clean commit, one phase after the other: npm run check, then qa:voice with
--quick, without a flag and with --bench, then qa:voice:gate. This takes long. Commit first.`);
const git = (...args) => execFileSync("git", args, {encoding:"utf8"}).trim();
const head = git("rev-parse","HEAD");
const port = process.env.QA_PORT;
if (port && !/^\d+$/.test(port)) throw Error("Use a numeric QA_PORT");
const folder = "dist/qa" + (port ? "-" + Number(port) : "");
const run = (...args) => {
  if (git("status","--porcelain") || git("rev-parse","HEAD") !== head)
    throw Error("Voice QA needs one clean commit across all phases");
  execFileSync("npm", ["run", ...args], {stdio:"inherit"});
};
const steps = stepRunner("voice-loop", ["check", "quick", "sweep", "bench", "gate"], { git: { commit: head, dirty: false } });
try {
  await steps.step("check", () => run("check"));
  await steps.step("quick", () => run("qa:voice", "--", "--quick"));
  await steps.step("sweep", () => run("qa:voice"));
  await steps.step("bench", () => run("qa:voice", "--", "--bench"));
  await steps.step("gate", () => run("qa:voice:gate", "--", ...["quick","sweep","bench"].map(mode => folder + "/voice-" + mode + ".json")));
} finally {
  writeGateScores("voice-loop", steps.records(), { log: console.log });
}
