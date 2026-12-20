// npm run proof: run every end-to-end proof again from scratch and write a dated report.
//
//   npm run proof                       every proof, once
//   npm run proof -- --only a,b         just these proofs
//   npm run proof -- --skip iphone-six  all but these
//   npm run proof -- --mutate           also break each proof's feature and expect the proof to fail
//   npm run proof -- --mutate-only      only the mutation runs
//   npm run proof -- --list [--json]    list proofs and their mutations
//   npm run proof -- --timeout-min 20   per-run time limit (default 60)
//   npm run proof -- --host m1mac ...   run on another computer over SSH (remote.mjs)
//
// Each run happens in its own process group (child.mjs), so a timeout kills the proof and anything
// it started, even when it blocks. A mutation counts as caught only when it makes a check fail
// that passes without it in the same place: patch mutations are compared with an unpatched
// control run in a scratch worktree, others with the clean run.
//
// Exit 0 when every proof passed (and, with --mutate, every mutation made its proof fail);
// 1 when a proof failed or a mutation went unnoticed; 2 for bad arguments or a broken proof file.
// Reports go to dist/proof/<stamp>/report.{json,md} and a copy of the JSON to
// $TOOLDRAWER_LOOP_HOME/proofs/<stamp>.json (default ~/.local/share/tooldrawer-loop), outside Git.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { join, dirname, resolve, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { validateProof, verdict, check } from "./contract.mjs";

const CHILD = join(dirname(fileURLToPath(import.meta.url)), "child.mjs");

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");
const PROOF_DIR = join(here, "proofs");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function loopHome(env = process.env) {
  return env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop");
}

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

// ---- Heavy-job slots shared by every thread on this Mac (see the goal rules). ----

export async function takeSlot(label, { dir = process.env.TOOLDRAWER_SLOT_DIR || join(loopHome(), "locks"), waitMs = 45 * 60000, log = console.error } = {}) {
  mkdirSync(dir, { recursive: true });
  const end = Date.now() + waitMs;
  let told = false;
  for (;;) {
    for (const n of [1, 2, 3]) {
      const slot = join(dir, "slot-" + n);
      try {
        mkdirSync(slot);
        writeFileSync(join(slot, "owner"), label + " pid " + process.pid + " " + new Date().toISOString() + "\n");
        return () => { try { rmSync(slot, { recursive: true, force: true }); } catch {} };
      } catch {}
    }
    if (Date.now() > end) throw Error("No heavy-job slot free after " + Math.round(waitMs / 60000) + " minutes");
    if (!told) { log("  waiting for a heavy-job slot in " + dir); told = true; }
    await delay(15000);
  }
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
function onSignal(sig) {
  for (const f of [...live].reverse()) { try { f(); } catch {} }
  process.exit(sig === "SIGINT" ? 130 : 143);
}

function killGroup(child, sig) {
  try { process.kill(-child.pid, sig); } catch {}
}

function runChild(p, { root, outDir, mutation, timeoutMs, log }) {
  const job = join(outDir, ".proof-job.json"), resultFile = join(outDir, ".proof-result.json");
  rmSync(resultFile, { force: true });
  writeFileSync(job, JSON.stringify({ file: p.file, mutation: mutation?.id ?? null, root, outDir, result: resultFile }));
  return new Promise(done => {
    // detached: the child leads its own process group, so a kill reaches whatever it spawned.
    const child = spawn(process.execPath, [CHILD, job], { cwd: root, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const stop = () => { killGroup(child, "SIGTERM"); setTimeout(() => killGroup(child, "SIGKILL"), 3000).unref(); };
    live.add(stop);
    let timedOut = false;
    const forward = buf => { for (const l of String(buf).split("\n")) if (l.trim()) log(l.startsWith("    ") ? l : "    " + l); };
    child.stdout.on("data", forward);
    child.stderr.on("data", forward);
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    child.on("error", e => { clearTimeout(timer); live.delete(stop); done({ error: "could not start the proof: " + e.message }); });
    child.on("close", code => {
      clearTimeout(timer);
      live.delete(stop);
      // Stop anything the proof left running in its group: servers, browsers, sleeping scripts.
      killGroup(child, "SIGTERM");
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
      release = await takeSlot("proof:" + p.id + (mutation ? ":" + mutation.id : ""), { log });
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

function parse(argv) {
  const o = { only: null, skip: [], mutate: false, mutateOnly: false, list: false, json: false, timeoutMin: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const ids = () => {
      const v = argv[++i];
      if (!v || v.startsWith("--")) throw Error(a + " needs a comma-separated list of proof ids");
      return v.split(",").filter(Boolean);
    };
    if (a === "--only") o.only = ids();
    else if (a === "--skip") o.skip = ids();
    else if (a === "--mutate") o.mutate = true;
    else if (a === "--mutate-only") o.mutate = o.mutateOnly = true;
    else if (a === "--list") o.list = true;
    else if (a === "--json") o.json = true;
    else if (a === "--timeout-min") o.timeoutMin = Number(argv[++i]);
    else throw Error("Unknown argument " + a);
  }
  if (!(o.timeoutMin > 0)) throw Error("--timeout-min needs a positive number");
  return o;
}

// Where this run happens: "local" on this Mac, or the label remote.mjs gives a fleet host.
export function hostOf(env = process.env) {
  const h = env.TOOLDRAWER_PROOF_HOST;
  return h && /^[a-z0-9][a-z0-9-]{0,31}$/.test(h) ? h : "local";
}

export async function main(argv = process.argv.slice(2), { log = console.error, proofDir = PROOF_DIR, outBase = join(ROOT, "dist", "proof"), root = ROOT } = {}) {
  if (argv.includes("--host")) return (await import("./remote.mjs")).remoteMain(argv, { log, outBase, loadProofs: () => loadProofs(proofDir), loopHome, markdown });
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

  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, onSignal);
  try { return await runAll(o, proofs, chosen, { log, outBase, root }); }
  finally { for (const sig of ["SIGINT", "SIGTERM"]) process.off(sig, onSignal); }
}

async function runAll(o, proofs, chosen, { log, outBase, root }) {
  // Reserve a stamp no other run holds, here or in the shared history (runs from other threads
  // may start in the same second). The placeholder is not a report until this run replaces it.
  const keep = join(loopHome(), "proofs");
  mkdirSync(keep, { recursive: true });
  let stamp, t = Date.now();
  for (;; t += 1000) {
    stamp = stampNow(new Date(t));
    if (existsSync(join(outBase, stamp))) continue;
    try { writeFileSync(join(keep, stamp + ".json"), '{"v":0,"reserved":true}\n', { flag: "wx" }); break; } catch {}
  }
  const outRoot = join(outBase, stamp);
  mkdirSync(outRoot, { recursive: true });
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
  process.exitCode = await main();
}
