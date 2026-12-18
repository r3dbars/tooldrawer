// One clean local candidate, one run directory. Serial phases keep model benchmarks isolated.
import { execFileSync } from "node:child_process";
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
run("check");
run("qa:voice", "--", "--quick");
run("qa:voice");
run("qa:voice", "--", "--bench");
run("qa:voice:gate", "--", ...["quick","sweep","bench"].map(mode => folder + "/voice-" + mode + ".json"));
