#!/usr/bin/env node
// Every score the release gate needs for this commit, from one command (docs/agent-loop.md,
// "Release gate"). It asks the gate which required checks have no clean stored score at HEAD, runs
// exactly those here inside one heavy-job slot it takes itself, then saves the records to the
// durable store. It refuses a dirty tree, and stops when HEAD moves during the run (the records
// written across the move are already marked dirty by the head guard in contracts.mjs).
// Every option: USAGE below, or npm run score:candidate -- --help
//
// `npm run release` prints this command when the candidate is missing scores. It never runs the
// bench itself: the bench is heavy and must wait for a slot, which a release must not.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { isMain, readArgs } from "../args.mjs";
import { saveCommit, scoresDir } from "./gate-scores.mjs";
import { gitRunner, loadScores } from "./history.mjs";
import { CANDIDATE_COMMAND, missingRequired } from "./release-scores.mjs";
import { preflight, preflightError } from "./preflight.mjs";
import { acquireSlot, waitingFor } from "./slots.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// One step per command; a step covers the required checks it writes. check runs the discovery
// sets too, so discovery is looked at again after it and skipped when it is already stored.
const STEPS = [
  { id: "check", covers: c => c.check === "check", cmd: "node", args: () => ["scripts/check.mjs"], needs: ["wrangler", "package", "models"] },
  { id: "discovery", covers: c => c.id === "discovery", cmd: "node", args: () => ["tests/discovery-bench.mjs", "--check"] },
  { id: "discovery-holdout", covers: c => c.id === "discovery-holdout", cmd: "node", args: () => ["tests/discovery-bench.mjs", "--check", "--holdout"] },
  { id: "local-package", covers: c => c.check === "local-package", cmd: "node",
    args: () => ["scripts/verify-local-package.mjs", "--release", "--skip-models", "--perf", "warn"], needs: ["package"] },
  // Never with saved models: this is the step that shows each tool can still download its own.
  { id: "qa-required", covers: c => c.check === "qa-required", cmd: "node", args: () => ["scripts/qa/required.mjs"], port: true, needs: ["wrangler"],
    env: { QA_MODEL_CACHE: "0" } },
  { id: "parity", covers: c => c.check === "parity", cmd: "node",
    args: (_, port) => ["scripts/parity/run.mjs", "--port", String(port)], port: true, needs: ["package", "wrangler"] },
  // One bench run for every missing task: one server, and its records are written once at the end.
  { id: "bench", covers: c => c.check.startsWith("bench."), cmd: "node",
    args: missing => ["scripts/bench/run.mjs", "--run", ...missing.filter(c => c.check.startsWith("bench.")).map(c => c.check.slice("bench.".length))], port: true },
];

// The commands that would fill in `missing`, in order. Pure, so the dry run and the tests can show it.
export function candidatePlan(missing, { port } = {}) {
  return STEPS.filter(s => missing.some(s.covers)).map(s => ({
    id: s.id, cmd: s.cmd, args: s.args(missing, port), checks: missing.filter(s.covers).map(c => c.id), needs: s.needs ?? [],
    env: { ...(s.port && { QA_PORT: String(port) }), ...s.env },
  }));
}

export async function freePort() {
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return port;
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
// Resolves the exit status. The command leads its own process group, so a signal also reaches what it started.
// It always arrives as SIGINT: on any other, Playwright ends and leaves its local server running.
const defaultRun = (cmd, args, { cwd, env }) => new Promise(done => {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: "inherit", detached: true });
  const forward = () => { try { process.kill(-child.pid, "SIGINT"); } catch { /* it just ended */ } };
  const end = status => { for (const sig of SIGNALS) process.off(sig, forward); done(status); };
  for (const sig of SIGNALS) process.on(sig, forward);
  child.on("error", () => end(1)).on("exit", code => end(code ?? 1));
});
const fmtMs = ms => ms >= 60000 ? `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s` : `${Math.round(ms / 1000)} s`;

/**
 * Fill in the candidate's missing scores. Every dependency is injectable. Returns
 * { ok, head, missingBefore, missingAfter, steps, saved, ms, refused }.
 * refused: "dirty", "head-moved", "stopped" or "preflight"; ok is true only when nothing required is missing.
 */
export async function candidate({ cwd = ROOT, port, dryRun = false, inSlot = false, owner, waitMs = 45 * 60000,
  git = gitRunner(cwd), run = defaultRun, load = commit => loadScores(commit, { dist: scoresDir() }), save = commit => saveCommit(commit),
  slot = acquireSlot, deps = root => preflight(root), clock = Date.now, log = console.log, metrics } = {}) {
  const started = clock();
  const head = git("rev-parse", "HEAD");
  const dirty = () => git("status", "--porcelain", "--untracked-files=no") !== "";
  const result = { ok: false, head, missingBefore: [], missingAfter: [], steps: [], saved: null, ms: 0, refused: null, port: null };
  const missing = () => missingRequired(head, { load, ...(metrics && { metrics }) });
  // A dirty tree scores records marked dirty, which the gate never counts: refuse before anything runs.
  if (dirty() && dryRun) log("The working tree has uncommitted changes: a real run would refuse.");
  else if (dirty()) {
    result.refused = "dirty";
    log(`Refused: the working tree has uncommitted changes, so every score would be marked dirty and the release gate would not count it. Commit or stash them, then run ${CANDIDATE_COMMAND} again.`);
    return result;
  }
  result.missingBefore = missing();
  if (!result.missingBefore.length) {
    result.ok = true;
    log(`${head.slice(0, 7)} already has every score the release gate needs. Nothing to run.`);
    return result;
  }
  const needsPort = STEPS.some(s => s.port && result.missingBefore.some(s.covers));
  if (needsPort && port == null) port = Number(process.env.QA_PORT) || await freePort();
  if (needsPort && !(Number.isInteger(port) && port >= 1024 && port <= 65535)) throw Error("--port needs a port from 1024 to 65535.");
  result.port = needsPort ? port : null;
  const plan = candidatePlan(result.missingBefore, { port });
  log(`${head.slice(0, 7)} is missing ${result.missingBefore.length} required check${result.missingBefore.length === 1 ? "" : "s"}: ${result.missingBefore.map(c => c.id).join(", ")}`);
  for (const s of plan) log(`  ${Object.entries(s.env).map(([k, v]) => k + "=" + v + " ").join("")}${s.cmd} ${s.args.join(" ")}`);
  if (dryRun) { result.missingAfter = result.missingBefore; return result; }

  const problems = deps(cwd).filter(p => plan.some(s => s.needs.includes(p.need)));
  if (problems.length) {
    result.refused = "preflight";
    throw Object.assign(preflightError(problems, CANDIDATE_COMMAND), { result });
  }

  // A long run looks for a free slot less often than most, so short jobs go first.
  const { release } = inSlot ? { release() {} } : await slot({ owner: owner ?? `score:candidate ${head.slice(0, 7)}`, timeoutMs: waitMs, pollMs: 25000,
    onWait: slots => log(waitingFor(slots)) });
  let stopped = null;
  const onSignal = sig => { stopped = sig; };
  for (const sig of SIGNALS) process.on(sig, onSignal);
  const where = () => {
    const now = git("rev-parse", "HEAD");
    if (now !== head) return `HEAD moved from ${head.slice(0, 7)} to ${now.slice(0, 7)}`;
    if (dirty()) return "the working tree changed";
    return null;
  };
  try {
    for (const s of plan) {
      const moved = where();
      if (moved) { result.refused = "head-moved"; log(`Stopped before ${s.id}: ${moved}. Records written across the move are marked dirty and do not count. Run ${CANDIDATE_COMMAND} again on a checkout that stays put.`); break; }
      // An earlier step may have written these already (check runs the discovery sets).
      const still = missing().filter(c => s.checks.includes(c.id));
      if (!still.length) { result.steps.push({ id: s.id, skipped: true, checks: [] }); log(`${s.id}: already stored by an earlier step`); continue; }
      const args = s.id === "bench" ? candidatePlan(still, { port }).find(p => p.id === "bench").args : s.args;
      log(`\n== ${s.id}: ${still.map(c => c.id).join(", ")}`);
      const t = clock();
      const status = await run(s.cmd, args, { cwd, env: s.env });
      result.steps.push({ id: s.id, checks: still.map(c => c.id), status, ms: clock() - t });
      if (stopped) { result.refused = "stopped"; log(`Stopped by ${stopped} during ${s.id}. No other step was started. Run ${CANDIDATE_COMMAND} again for what is missing.`); break; }
    }
    if (!result.refused) {
      const moved = where();
      if (moved) { result.refused = "head-moved"; log(`${moved} during the run. Its records are marked dirty and were not saved. Run ${CANDIDATE_COMMAND} again on a checkout that stays put.`); }
    }
    if (!result.refused) result.saved = save(head);
  } finally {
    for (const sig of SIGNALS) process.off(sig, onSignal);
    release();
  }
  result.missingAfter = missing();
  result.ms = clock() - started;
  result.ok = !result.refused && !result.missingAfter.length;
  log(`\nscore:candidate ${head.slice(0, 7)} in ${fmtMs(result.ms)}:`);
  for (const s of result.steps) log(`  ${s.skipped ? "skip" : s.status === 0 ? "ok  " : "FAIL"} ${s.id}${s.checks.length ? " (" + s.checks.join(", ") + ")" : ""}${s.ms != null ? " " + fmtMs(s.ms) : ""}`);
  if (result.saved) log(`Saved ${result.saved.added} new score${result.saved.added === 1 ? "" : "s"} for ${head.slice(0, 7)} to the score store (${result.saved.kept} already there).`);
  if (result.missingAfter.length) log(`Still missing: ${result.missingAfter.map(c => c.id).join(", ")}. A failed run records a failure, not a pass; one that never wrote a record leaves its check missing.`);
  else if (!result.refused) log(`Every required check has a stored score at ${head.slice(0, 7)}. The release gate will now compare it with the last release.`);
  return result;
}

const USAGE = `Usage: ${CANDIDATE_COMMAND} [-- options]

Runs every check the release gate still needs at this commit, in one heavy-job slot, and saves the scores.

  --dry-run         Only print what is missing and the commands it would run
  --port N          QA_PORT of the browser steps (default: QA_PORT from the environment, else a free port)
  --wait MINUTES    How long to wait for a slot (default 45)
  --owner NAME      Written into the slot
  --in-slot         You already hold a slot

Exit status: 0 nothing is missing, 1 something still is, 2 it refused or HEAD moved, 130 stopped.`;

// flags are the values of the options in USAGE.
export async function main(flags, io = {}) {
  const log = io.log ?? console.log, error = io.error ?? console.error;
  const wait = Number(flags.wait ?? 45);
  if (!(wait > 0)) { error(USAGE + "\n\n--wait needs a number of minutes."); return 2; }
  try {
    const r = await candidate({ ...io, log, port: flags.port == null ? undefined : Number(flags.port), dryRun: flags["dry-run"],
      inSlot: flags["in-slot"], owner: flags.owner, waitMs: wait * 60000 });
    if (flags["dry-run"]) return 0;
    return r.ok ? 0 : r.refused === "stopped" ? 130 : r.refused ? 2 : 1;
  } catch (e) { error(e.message); return 2; }
}

if (isMain(import.meta)) {
  const flag = { type: "boolean" }, value = { type: "string" };
  process.exitCode = await main(readArgs("score:candidate", USAGE, { "dry-run": flag, port: value, wait: value, owner: value, "in-slot": flag }));
}
