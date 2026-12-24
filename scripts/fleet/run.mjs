// Package the same source snapshot once, then run it in isolated directories.
// The receiver only needs a normal user shell, Node/npm, tar, Bun, Wrangler and Chrome.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { ARCHIVE_PATHS, plan, suites, validateReceipt, playwrightArgs, selection, hostQaRun } from "./plan.mjs";
import { guardArgs, refuse } from "../args.mjs";
import { newQaRun } from "../../src/telemetry/qa-run.js";
import { fromFleetSummary } from "../loop/collect.mjs";
import { writeGateScores } from "../loop/gate-scores.mjs";

const USAGE = `Usage: npm run qa:fleet -- [${Object.keys(suites).join("|")}] [local or an SSH host alias]...
  [--workers 2] [--repeat 1] [--seed N] [--headed] [--fresh] [--dry-run]`;
guardArgs("qa:fleet", USAGE);
const args = process.argv.slice(2);
let planned;
try { planned = plan(args.filter(arg => arg !== "--dry-run")); } catch (error) { refuse(error.message.split(". To specify")[0], USAGE); }
const { targets, ...options } = planned;
if (args.includes("--dry-run")) {
  const seeds = Array.from({ length: options.repeat }, (_, i) => (options.seed + i) >>> 0);
  console.log(JSON.stringify({ dryRun: true, targets, seeds, options, playwright: playwrightArgs(options) }, null, 2));
  process.exit(0);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const id = new Date().toISOString().replace(/[-:.]/g, "") + "-" + randomUUID().slice(0, 8);
const base = "dist/fleet/" + id;
mkdirSync(base, { recursive: true, mode: 0o700 });
const archive = base + "/inputs.tar.gz";
const files = new Set(
  git("ls-files", "-z", "--", ...ARCHIVE_PATHS)
    .split("\0")
    .filter(Boolean),
);
// Include the runner itself during development, even before its first commit.
for (const name of ["plan", "run", "worker"]) files.add("scripts/fleet/" + name + ".mjs");
const digest = createHash("sha256");
for (const file of [...files].sort()) {
  if (realpathSync(file) !== resolve(file) || !statSync(file).isFile() || /(^|\/)\.(env|dev\.vars)/.test(file))
    throw Error("Unexpected test input " + file);
  digest
    .update(file)
    .update("\0")
    .update(createHash("sha256").update(readFileSync(file)).digest());
}
const list = execFileSync(
  process.execPath,
  ["node_modules/@playwright/test/cli.js", ...playwrightArgs(options), "--list", "--reporter=json"],
  {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, QA_WEBGPU: options.suite === "gpu" ? "1" : "0" },
  },
);
const job = {
  id,
  // One QA run id per fleet job. Each host adds its own suffix (hostQaRun), and
  // its Playwright run, receipt and any audit events carry "<qa_run>-<host>".
  qa_run: newQaRun(),
  ...options,
  selection: selection(JSON.parse(list)),
  commit: git("rev-parse", "HEAD"),
  dirty: !!git("status", "--porcelain"),
  source: digest.digest("hex"),
};
const json = (data) => JSON.stringify(data, null, 2) + "\n";
writeFileSync(base + "/qa-run.json", json(job));
execFileSync("tar", ["-czf", archive, ...files, "-C", base, "qa-run.json"], {
  env: { ...process.env, COPYFILE_DISABLE: "1" },
});
const sha = createHash("sha256").update(readFileSync(archive)).digest("hex");
console.log(
  base,
  options.suite,
  "seed",
  options.seed,
  job.commit.slice(0, 8),
  job.dirty ? "with local edits" : "clean",
);

// No forwarding, host-key prompts, remote checkout changes or long-lived listener.
// The only substitutions here are a generated run ID and the archive digest.
const remote = `set -eu
umask 077
export PATH="$HOME/.local/node/bin:$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
mkdir -p "$HOME/.cache/tooldrawer-qa"
cd "$HOME/.cache/tooldrawer-qa"
mkdir ${id}
cd ${id}`;
// QA_RUN is a validated label (lowercase letters, digits and one dash), safe to inline.
const bootstrapFor = (run) => `set -eu
umask 077
export QA_RUN=${run} TOOLDRAWER_QA_RUN=${run}
cat > inputs.tar.gz
node -e 'if(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync("inputs.tar.gz")).digest("hex")!=="${sha}")process.exit(1)'
tar -xzf inputs.tar.gz
exec node scripts/fleet/worker.mjs`;

async function dispatch(target, index) {
  const local = target === "local";
  const run = hostQaRun(job.qa_run, target, index);
  const bootstrap = bootstrapFor(run);
  const dir = base + "/hosts/" + target;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const linked = local && !options.fresh;
  if (linked) {
    execFileSync("tar", ["-xzf", archive, "-C", dir]);
    symlinkSync(resolve("node_modules"), dir + "/node_modules", "dir");
    mkdirSync(dir + "/dist");
    if (existsSync("dist/qa-models")) symlinkSync(resolve("dist/qa-models"), dir + "/dist/qa-models", "dir");
  }
  const args = linked
    ? ["scripts/fleet/worker.mjs"]
    : local
      ? ["-c", bootstrap]
      : [
          "-T",
          "-oBatchMode=yes",
          "-oStrictHostKeyChecking=yes",
          "-oConnectTimeout=8",
          "-oClearAllForwardings=yes",
          "-oForwardAgent=no",
          "-oForwardX11=no",
          "-oServerAliveInterval=15",
          "-oServerAliveCountMax=3",
          target,
          remote + "\n" + bootstrap,
        ];
  const fd = openSync(archive, "r");
  const proc = spawn(linked ? process.execPath : local ? "sh" : "ssh", args, {
    cwd: dir,
    env: { ...process.env, QA_RUN: run, TOOLDRAWER_QA_RUN: run },
    stdio: [linked ? "ignore" : fd, "pipe", "pipe"],
  });
  closeSync(fd);
  let stdout = "",
    stderr = "";
  proc.stdout.on("data", (b) => (stdout += b));
  proc.stderr.on("data", (b) => (stderr += b));
  const exit = await new Promise((ok, fail) => {
    proc.on("error", fail);
    proc.on("close", ok);
  });
  writeFileSync(dir + "/runner.log", stderr);
  if (!stdout.trim()) {
    const reason = /does not permit|Permission denied/.test(stderr)
      ? "SSH denied"
      : /Connection refused/.test(stderr)
        ? "SSH refused"
        : "No receipt";
    throw Error(reason + ". Inspect " + dir + "/runner.log");
  }
  return validateReceipt(job, JSON.parse(stdout), exit);
}
const results = await Promise.all(
  targets.map(async (target, index) => {
    const receipt = await dispatch(target, index).catch((error) => ({ status: "blocked", reason: error.message }));
    writeFileSync(base + "/hosts/" + target + "/report.json", json(receipt));
    console.log(
      target,
      receipt.status,
      receipt.reason || receipt.runs.map((r) => r.passed + "/" + r.total).join(", "),
    );
    return { target, ...receipt };
  }),
);
writeFileSync(base + "/summary.json", json({ job, archiveSha256: sha, results }));
if (results.some((r) => r.status !== "passed")) process.exitCode = 1;
// Score records (docs/agent-loop.md): one set per host, blocked hosts included.
try {
  writeGateScores("fleet", fromFleetSummary({ job, results }), { log: console.log });
} catch (error) {
  console.error("Fleet scores not written: " + error.message);
  process.exitCode = 1;
}
