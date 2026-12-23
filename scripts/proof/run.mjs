// npm run proof: run every end-to-end proof again from scratch and write a dated report.
// Every option: USAGE below, or npm run proof -- --help
//
// Each run happens in its own process group (child.mjs), so a timeout kills the proof and anything
// it started, even when it blocks. A mutation counts as caught only when it makes a check fail
// that passes without it in the same place: patch mutations are compared with an unpatched
// control run in a scratch worktree, others with the clean run.
//
// Exit 0 when every proof passed (and, with --mutate, every mutation made its proof fail);
// 1 when a proof failed or a mutation went unnoticed; 2 for bad arguments, a broken proof file or a
// report folder it cannot write to.
// Reports go to dist/proof/<stamp>/report.{json,md} and a copy of the JSON to
// $TOOLDRAWER_LOOP_HOME/proofs/<stamp>.json (default ~/.local/share/tooldrawer-loop), outside Git.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { join, dirname, resolve, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { readArgs } from "../args.mjs";
import { validateProof, verdict, check } from "./contract.mjs";
import { loopHome } from "../loop/history.mjs";
import { acquireSlot, waitingFor } from "../loop/slots.mjs";

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "child.mjs");

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
const PROOF_DIR = join(here, "proofs");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export async function loadProofs(dir = PROOF_DIR) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const f of readdirSync(dir).filter(f => f.endsWith(".mjs")).sort()) {
    const mod = await import(pathToFileURL(join(dir, f)).href);
    const p = validateProof(mod.proof, f);
    if (p.id + ".mjs" !== f) throw Error("Proof id " + p.id + " does not match " + f);
    Object.defineProperty(p, "file", { value: join(dir, f), enumerable: false });
    out.push(p);
  }
  return out;
}

// ---- Mutations run in a scratch worktree at HEAD plus the working tree's changes. ----

export function makeScratch(mutation, { root = ROOT } = {}) {
  const dir = join(os.tmpdir(), "td-proof-" + mutation.id + "-" + process.pid + "-" + Date.now());
  git(root, "worktree", "add", "--detach", "--quiet", dir, "HEAD");
  try {
    const diff = execFileSync("git", ["diff", "HEAD", "--binary"], { cwd: root, maxBuffer: 1 << 28 });
    if (diff.length) execFileSync("git", ["apply", "--whitespace=nowarn"], { cwd: dir, input: diff });
    for (const f of git(root, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), readFileSync(join(root, f)));
    }
    // The CLI package keeps its own dependencies (the phone proofs speak and transcribe with it).
    for (const rel of ["node_modules", "packages/tooldrawer/node_modules"]) {
      const nm = join(root, rel);
      if (existsSync(nm) && existsSync(dirname(join(dir, rel)))) symlinkSync(resolveLink(nm), join(dir, rel));
    }
    // Errors from here on are the mutation's own fault, not the scratch worktree's.
    const invalid = msg => Object.assign(Error("Mutation " + mutation.id + ": " + msg), { invalid: true });
    for (const e of mutation.patch || []) {
      const file = join(dir, e.file);
      if (!existsSync(file)) throw invalid(e.file + " does not exist");
      const text = readFileSync(file, "utf8");
      const at = text.indexOf(e.find);
      if (at < 0 || text.indexOf(e.find, at + 1) >= 0) throw invalid("text to replace must occur exactly once in " + e.file);
      writeFileSync(file, text.slice(0, at) + e.replace + text.slice(at + e.find.length));
      const bad = unparsable(file);
      if (bad) throw invalid("leaves " + e.file + " unparsable: " + bad);
    }
  } catch (err) { dropScratch(dir, root); throw err; }
  return dir;
}

// A patch that breaks the syntax of a file breaks everything that loads it: whatever check fails
// then says nothing about the behavior the mutation describes.
function unparsable(file) {
  const ext = extname(file);
  if (ext === ".json") { try { JSON.parse(readFileSync(file, "utf8")); return null; } catch (e) { return e.message.split("\n")[0]; } }
  if (![".js", ".mjs", ".cjs"].includes(ext)) return null;
  const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  return r.status === 0 ? null : (String(r.stderr).split("\n").find(l => /Error/.test(l)) || "syntax error").trim().slice(0, 200);
}

function resolveLink(p) {
  try { return execFileSync("realpath", [p], { encoding: "utf8" }).trim(); } catch { return p; }
}

export function dropScratch(dir, root = ROOT) {
  try { git(root, "worktree", "remove", "--force", dir); } catch { rmSync(dir, { recursive: true, force: true }); }
}

// ---- One proof run, in a child process group the runner can kill. ----

// Cleanups for the slot, the child and the scratch worktree, run if the runner itself is stopped.
const live = new Set();
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];
let stopping = false;
async function onSignal(sig) {
  stopping = true;
  for (const f of [...live].reverse()) { try { await f(); } catch {} }
  process.exit(128 + os.constants.signals[sig]);
}

// Ends whatever still runs in the child's process group. SIGINT goes first: on any other signal Playwright ends
// and leaves its local server running. What is still there after ten seconds is killed.
async function endGroup(child) {
  const signal = sig => { try { return process.kill(-child.pid, sig); } catch { return false; } };
  signal("SIGINT");
  for (const end = Date.now() + 10000; signal(0) && Date.now() < end;) await delay(100);
  signal("SIGKILL");
}

function runChild(p, { root, outDir, mutation, timeoutMs, log }) {
  const job = join(outDir, ".proof-job.json"), resultFile = join(outDir, ".proof-result.json");
  rmSync(resultFile, { force: true });
  writeFileSync(job, JSON.stringify({ file: p.file, mutation: mutation?.id ?? null, root, outDir, result: resultFile }));
  return new Promise(done => {
    // detached: the child leads its own process group, so a kill reaches whatever it spawned.
    const child = spawn(process.execPath, [CHILD, job], { cwd: root, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    // Only once: a later SIGINT ends Playwright before it has closed its server.
    let ended;
    const stop = () => ended ??= endGroup(child);
    live.add(stop);
    let timedOut = false;
    const forward = buf => { for (const l of String(buf).split("\n")) if (l.trim()) log(l.startsWith("    ") ? l : "    " + l); };
    child.stdout.on("data", forward);
    child.stderr.on("data", forward);
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    child.on("error", e => { clearTimeout(timer); live.delete(stop); done({ error: "could not start the proof: " + e.message }); });
    child.on("close", async code => {
      clearTimeout(timer);
      // Stop anything the proof left running in its group: servers, browsers, sleeping scripts.
      await stop();
      if (stopping) return; // onSignal ends this process, and no other proof may start before that.
      live.delete(stop);
      if (timedOut) return done({ error: "Timed out after " + +(timeoutMs / 60000).toFixed(2) + " min" });
      let out = null;
      try { out = JSON.parse(readFileSync(resultFile, "utf8")); } catch {}
      done(out || { error: "proof process exited " + code + " without a result" });
    });
  });
}

async function runOne(p, { root, outDir, mutation, timeoutMs, log }) {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  let result = {}, release = () => {};
  try {
    if ((p.needs || []).includes("slot")) {
      // On another host a run has its own loop home but shares that host's slots (remote.mjs).
      ({ release } = await acquireSlot({ owner: "proof:" + p.id + (mutation ? ":" + mutation.id : ""), home: process.env.TOOLDRAWER_SLOT_HOME,
        timeoutMs: 45 * 60000, onWait: slots => log(waitingFor(slots)) }));
      live.add(release);
    }
    result = await runChild(p, { root, outDir, mutation, timeoutMs, log });
  } catch (e) {
    result = { error: String(e?.message || e).split("\n")[0].slice(0, 400) };
  } finally { release(); live.delete(release); }
  const error = result.error || null;
  const checks = (Array.isArray(result.checks) ? result.checks : []).map(c => ({ ...check(String(c?.name || "unnamed"), c?.pass, c?.expected, c?.observed),
    ...(c?.infra === true && { infra: true }) }));
  return {
    verdict: error ? "fail" : verdict({ checks }), error, checks, evidence: result.evidence || {},
    ms: Date.now() - started,
  };
}

// The newest stored clean run of a proof at this commit from the last day, so --mutate-only on a
// slow proof (a phone, production) need not repeat a clean run that just happened.
function storedRun(id, commit, { dir = join(loopHome(), "proofs"), maxAgeMs = 86400000 } = {}) {
  if (!existsSync(dir)) return null;
  for (const f of readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}T\d{6}Z\.json$/.test(f)).sort().reverse()) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (Date.now() - Date.parse(r.started_at) > maxAgeMs) return null;
      const row = r.commit === commit && r.proofs?.find(x => x.id === id && (x.verdict === "pass" || x.verdict === "fail") && !x.error);
      if (row) return { verdict: row.verdict, error: null, checks: row.checks || [], ms: row.ms, stamp: r.stamp };
    } catch {}
  }
  return null;
}

// ---- Was a mutation caught, and for the right reason? ----
//
// caught          a check failed that passes without the mutation (in the baseline run)
// not_caught      every check passed
// infrastructure  the proof threw or timed out, the baseline itself could not run, or the only
//                 failing checks also fail without the mutation or are marked `infra` (the
//                 environment, such as the device or the release, rather than the feature)
// invalid         the mutation could not be applied, or left a file that does not parse
export function classify(res, baseline) {
  const failed = res.checks.filter(c => !c.pass).map(c => c.name);
  if (res.invalid) return { outcome: "invalid", caught: false, failed, new_failures: [], reason: res.error };
  if (res.error) return { outcome: "infrastructure", caught: false, failed, new_failures: [], reason: "the proof did not finish: " + res.error };
  if (baseline?.error) return { outcome: "infrastructure", caught: false, failed, new_failures: [], reason: "the run without the mutation did not finish: " + baseline.error };
  const before = new Set((baseline?.checks || []).filter(c => !c.pass).map(c => c.name));
  const infra = new Set(res.checks.filter(c => c.infra).map(c => c.name));
  const fresh = failed.filter(n => !before.has(n) && !infra.has(n));
  if (fresh.length) return { outcome: "caught", caught: true, failed, new_failures: fresh, reason: null };
  if (failed.length) return { outcome: "infrastructure", caught: false, failed, new_failures: [],
    reason: failed.every(n => infra.has(n)) ? "only environment checks failed" : "only checks that also fail without the mutation, or environment checks, failed" };
  return { outcome: "not_caught", caught: false, failed, new_failures: [], reason: res.verdict === "pass" ? "every check passed" : "no check failed" };
}

const OUTCOME_LABEL = { caught: "caught", not_caught: "NOT CAUGHT", infrastructure: "NOT CAUGHT (infrastructure)", invalid: "NOT CAUGHT (invalid mutation)" };

function stampNow(d = new Date()) {
  return d.toISOString().replace(/[:]/g, "").replace(/\.\d+Z$/, "Z");
}

export function markdown(report) {
  const lines = ["# ToolDrawer proof run " + report.stamp, "",
    "Commit `" + report.commit.slice(0, 12) + "`" + (report.dirty ? " with uncommitted changes" : "") + (report.host && report.host !== "local" ? ", on host `" + report.host + "`" : "") +
      ". Overall: **" + report.verdict.toUpperCase() + "**.", "",
    ...(report.skipped?.length ? ["Partial run: " + report.proofs.length + " of " + (report.proofs.length + report.skipped.length) + " proofs. Not run: " + report.skipped.join(", ") + ".", ""] : []),
    "| Proof | Result | Checks | Time | Mutations caught |", "| --- | --- | --- | --- | --- |"];
  for (const r of report.proofs) {
    const m = r.mutations.length ? r.mutations.filter(x => x.caught).length + "/" + r.mutations.length : "not run";
    lines.push(`| ${r.title} | ${r.verdict} | ${r.checks.filter(c => c.pass).length}/${r.checks.length} | ${Math.round(r.ms / 1000)} s | ${m} |`);
  }
  for (const r of report.proofs) {
    lines.push("", "## " + r.title + " — " + r.verdict, "");
    if (r.error) lines.push("Error: " + r.error, "");
    for (const c of r.checks) lines.push(`- ${c.pass ? "PASS" : "FAIL"} ${c.name}: expected ${c.expected}, observed ${c.observed}`);
    if (r.control) lines.push(`- Control run (scratch worktree, no mutation): ${r.control.verdict}${r.control.error ? " — " + r.control.error : ""}`);
    for (const m of r.mutations) {
      const why = m.caught ? "failed: " + m.new_failures.join(", ") : m.reason || m.error || "";
      lines.push(`- Mutation \`${m.id}\` (${m.describe}): ${OUTCOME_LABEL[m.outcome] || (m.caught ? "caught" : "NOT CAUGHT")}${why ? " — " + why : ""}`);
    }
  }
  return lines.join("\n") + "\n";
}

const USAGE = `Usage: npm run proof [-- options]

Runs every end-to-end proof from scratch and writes a dated report. A run of every proof needs a paired
iPhone and Keychain secrets, so start with --list.

  --list            Only list the proofs, what each one needs and its mutations
  --only a,b        Just these proofs
  --skip a,b        All but these
  --mutate          Also break each proof's feature and expect the proof to fail
  --mutate-only     Only the mutation runs
  --timeout-min N   Time limit of each run (default 60)
  --host a,b        Run on these computers over SSH instead (scripts/proof/remote.mjs)
  --json            Print the report or the list as JSON

Exit status: 0 every proof passed, 1 a proof failed or a mutation went unnoticed, 2 it could not run.`;

const flag = { type: "boolean" }, value = { type: "string" };
const FLAGS = { list: flag, only: value, skip: value, mutate: flag, "mutate-only": flag, "timeout-min": value, json: flag };

function parse(argv) {
  const { values: v } = parseArgs({ args: argv, options: FLAGS });
  const ids = list => list?.split(",").filter(Boolean), timeoutMin = Number(v["timeout-min"] ?? 60);
  if (!(timeoutMin > 0)) throw Error("--timeout-min needs a positive number");
  return { only: ids(v.only), skip: ids(v.skip) ?? [], mutate: v.mutate || v["mutate-only"], mutateOnly: v["mutate-only"], list: v.list, json: v.json, timeoutMin };
}

// Where this run happens: "local" on this Mac, or the label remote.mjs gives a fleet host.
export function hostOf(env = process.env) {
  const h = env.TOOLDRAWER_PROOF_HOST;
  return h && /^[a-z0-9][a-z0-9-]{0,31}$/.test(h) ? h : "local";
}

export async function main(argv = process.argv.slice(2), { log = console.error, proofDir = PROOF_DIR, outBase = join(ROOT, "dist", "proof"), root = ROOT } = {}) {
  if (argv.some(a => a.split("=")[0] === "--host")) return (await import("./remote.mjs")).remoteMain(argv, { log, outBase, loadProofs: () => loadProofs(proofDir), loopHome, markdown });
  let o, proofs;
  try { o = parse(argv); proofs = await loadProofs(proofDir); } catch (e) { log(e.message); return 2; }
  const known = new Set(proofs.map(p => p.id));
  for (const id of [...(o.only || []), ...o.skip]) if (!known.has(id)) { log("Unknown proof " + id + ". Known: " + [...known].join(", ")); return 2; }
  if (o.list) {
    const rows = proofs.map(p => ({ id: p.id, title: p.title, needs: p.needs || [], mutations: (p.mutations || []).map(m => ({ id: m.id, describe: m.describe })) }));
    console.log(o.json ? JSON.stringify(rows, null, 2) : rows.map(r => `${r.id}  ${r.title}  [${r.needs.join(", ")}]  mutations: ${r.mutations.map(m => m.id).join(", ") || "none"}`).join("\n"));
    return 0;
  }
  const chosen = proofs.filter(p => (!o.only || o.only.includes(p.id)) && !o.skip.includes(p.id));
  if (!chosen.length) { log("No proofs to run."); return 2; }
  const host = hostOf();
  const stuck = chosen.filter(p => host !== "local" && (p.needs || []).some(n => n === "iphone" || n === "keychain"));
  if (stuck.length) { log("Host " + host + " cannot run " + stuck.map(p => p.id + " (needs " + p.needs.join(", ") + ")").join(", ") + ": only this Mac has the phone and the Keychain."); return 2; }

  for (const sig of SIGNALS) process.on(sig, onSignal);
  try { return await runAll(o, proofs, chosen, { log, outBase, root }); }
  finally { for (const sig of SIGNALS) process.off(sig, onSignal); }
}

async function runAll(o, proofs, chosen, { log, outBase, root }) {
  // Reserve a stamp no other run holds, here or in the shared history (runs from other threads
  // may start in the same second). The placeholder is not a report until this run replaces it.
  const keep = join(loopHome(), "proofs");
  let stamp, outRoot;
  try {
    mkdirSync(keep, { recursive: true });
    for (let t = Date.now(); !outRoot; t += 1000) {
      stamp = stampNow(new Date(t));
      if (existsSync(join(outBase, stamp))) continue;
      try { writeFileSync(join(keep, stamp + ".json"), '{"v":0,"reserved":true}\n', { flag: "wx" }); }
      catch (e) { if (e.code === "EEXIST") continue; throw e; }
      outRoot = join(outBase, stamp);
    }
    mkdirSync(outRoot, { recursive: true });
  } catch (e) { log("Could not write the report: " + e.message); return 2; }
  const report = { v: 1, stamp, started_at: new Date().toISOString(), commit: git(root, "rev-parse", "HEAD"),
    dirty: !!git(root, "status", "--porcelain"), host: hostOf(),
    machine: { os: os.platform(), arch: os.arch(), node: process.version, cpus: os.cpus().length },
    mode: o.mutateOnly ? "mutate-only" : o.mutate ? "proof+mutate" : "proof",
    skipped: proofs.filter(p => !chosen.includes(p)).map(p => p.id), proofs: [] };
  const timeoutMs = o.timeoutMin * 60000;

  // A scratch worktree with the patch (or none) applied, removed again however the run ends.
  const inScratch = async (p, m, outDir, mutation) => {
    let dir = null, stop = null;
    try {
      dir = makeScratch(m, { root });
      stop = () => dropScratch(dir, root);
      live.add(stop);
      return await runOne(p, { root: dir, outDir, mutation, timeoutMs, log });
    } catch (e) {
      return { verdict: "error", invalid: !!e.invalid, error: "could not apply mutation: " + String(e.message).split("\n")[0], checks: [], ms: 0 };
    } finally { if (stop) { live.delete(stop); stop(); } }
  };

  for (const p of chosen) {
    log("proof " + p.id + ": " + p.title);
    const row = { id: p.id, title: p.title, needs: p.needs || [], verdict: "not_run", checks: [], evidence: {}, ms: 0, error: null, mutations: [] };
    if (!o.mutateOnly) {
      Object.assign(row, await runOne(p, { root, outDir: join(outRoot, p.id), mutation: null, timeoutMs, log }));
      log("  " + row.verdict.toUpperCase() + " " + row.checks.filter(c => c.pass).length + "/" + row.checks.length + " checks" + (row.error ? " — " + row.error : ""));
      for (const c of row.checks.filter(c => !c.pass)) log("    FAIL " + c.name + ": expected " + c.expected + ", observed " + c.observed);
    }
    if (o.mutate) {
      const muts = p.mutations || [];
      if (!muts.length) row.mutations.push({ id: "none", describe: "No mutation defined", verdict: "n/a", caught: false, outcome: "invalid",
        error: "proof defines no mutation", reason: "proof defines no mutation", failed_checks: [], new_failures: [] });
      // Baselines: a patch mutation runs in a scratch worktree, so it is compared with the same proof
      // in a scratch worktree without the patch. That catches a scratch that lacks generated or
      // ignored files the proof needs. Other mutations are compared with the clean run.
      let control = null, clean = o.mutateOnly ? null : row;
      if (muts.some(m => (m.patch || []).length)) {
        log("  control run: scratch worktree, no mutation");
        control = await inScratch(p, { id: "control", patch: [] }, join(outRoot, p.id, "control"), null);
        row.control = { verdict: control.verdict, error: control.error, failed_checks: control.checks.filter(c => !c.pass).map(c => c.name), ms: control.ms };
        log("  control " + control.verdict + (control.error ? ", " + control.error : ""));
      }
      for (const m of muts) {
        const patched = (m.patch || []).length > 0;
        if (!patched && !clean) {
          clean = storedRun(p.id, report.commit);
          if (clean) log("  baseline for mutations without a patch: stored clean run " + clean.stamp);
          else {
            log("  clean run as the baseline for mutations without a patch");
            clean = await runOne(p, { root, outDir: join(outRoot, p.id, "baseline"), mutation: null, timeoutMs, log });
          }
          row.baseline = { verdict: clean.verdict, error: clean.error, failed_checks: clean.checks.filter(c => !c.pass).map(c => c.name), ms: clean.ms,
            ...(clean.stamp && { stored: clean.stamp }) };
        }
        const outDir = join(outRoot, p.id, "mutation-" + m.id);
        const res = patched ? await inScratch(p, m, outDir, m) : await runOne(p, { root, outDir, mutation: m, timeoutMs, log });
        const c = classify(res, patched ? control : clean);
        row.mutations.push({ id: m.id, describe: m.describe, verdict: res.verdict, caught: c.caught, outcome: c.outcome, error: res.error,
          reason: c.reason, failed_checks: c.failed, new_failures: c.new_failures, baseline: patched ? "scratch-control" : "clean" });
        log("  mutation " + m.id + ": " + OUTCOME_LABEL[c.outcome] + (c.caught ? " by " + c.new_failures.length + " check(s)" : c.reason ? " — " + c.reason : ""));
      }
    }
    report.proofs.push(row);
  }

  report.finished_at = new Date().toISOString();
  const proofOk = o.mutateOnly || report.proofs.every(r => r.verdict === "pass");
  const mutOk = !o.mutate || report.proofs.every(r => r.mutations.every(m => m.caught));
  report.verdict = proofOk && mutOk ? "pass" : "fail";
  mkdirSync(outRoot, { recursive: true });
  writeFileSync(join(outRoot, "report.json"), JSON.stringify(report, null, 2) + "\n");
  writeFileSync(join(outRoot, "report.md"), markdown(report));
  writeFileSync(join(keep, stamp + ".json"), JSON.stringify(report, null, 2) + "\n");
  if (o.json) console.log(JSON.stringify(report, null, 2));
  else console.log(markdown(report));
  log("report: " + join(outRoot, "report.md") + "\ncopy: " + join(keep, stamp + ".json"));
  return report.verdict === "pass" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  readArgs("proof", USAGE, { ...FLAGS, host: value });
  process.exitCode = await main();
}
