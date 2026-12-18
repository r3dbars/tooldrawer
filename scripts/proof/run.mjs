// npm run proof: run every end-to-end proof again from scratch and write a dated report.
//
//   npm run proof                       every proof, once
//   npm run proof -- --only a,b         just these proofs
//   npm run proof -- --skip iphone-six  all but these
//   npm run proof -- --mutate           also break each proof's feature and expect the proof to fail
//   npm run proof -- --mutate-only      only the mutation runs
//   npm run proof -- --list [--json]    list proofs and their mutations
//
// Exit 0 when every proof passed (and, with --mutate, every mutation made its proof fail);
// 1 when a proof failed or a mutation went unnoticed; 2 for bad arguments or a broken proof file.
// Reports go to dist/proof/<stamp>/report.{json,md} and a copy of the JSON to
// $TOOLDRAWER_LOOP_HOME/proofs/<stamp>.json (default ~/.local/share/tooldrawer-loop), outside Git.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { validateProof, verdict, check } from "./contract.mjs";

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
    for (const e of mutation.patch || []) {
      const file = join(dir, e.file);
      const text = readFileSync(file, "utf8");
      const at = text.indexOf(e.find);
      if (at < 0 || text.indexOf(e.find, at + 1) >= 0) throw Error("Mutation " + mutation.id + ": text to replace must occur exactly once in " + e.file);
      writeFileSync(file, text.slice(0, at) + e.replace + text.slice(at + e.find.length));
    }
  } catch (err) { dropScratch(dir, root); throw err; }
  return dir;
}

function resolveLink(p) {
  try { return execFileSync("realpath", [p], { encoding: "utf8" }).trim(); } catch { return p; }
}

export function dropScratch(dir, root = ROOT) {
  try { git(root, "worktree", "remove", "--force", dir); } catch { rmSync(dir, { recursive: true, force: true }); }
}

// ---- One proof run. ----

async function runOne(p, { root, outDir, mutation, timeoutMs, log }) {
  const started = Date.now();
  mkdirSync(outDir, { recursive: true });
  const ctx = { root, outDir, mutation, log: (...a) => log("    " + a.join(" ")), env: { ...process.env, ...(mutation?.env || {}) } };
  let result, error = null, release = () => {};
  try {
    if ((p.needs || []).includes("slot")) release = await takeSlot("proof:" + p.id + (mutation ? ":" + mutation.id : ""), { log });
    let timer;
    result = await Promise.race([
      p.run(ctx),
      new Promise((_, no) => { timer = setTimeout(() => no(Error("Timed out after " + Math.round(timeoutMs / 60000) + " min")), timeoutMs); }),
    ]).finally(() => clearTimeout(timer));
  } catch (e) {
    error = String(e?.message || e).split("\n")[0].slice(0, 400);
  } finally { release(); }
  const checks = (Array.isArray(result?.checks) ? result.checks : []).map(c => check(String(c?.name || "unnamed"), c?.pass === true, c?.expected, c?.observed));
  return {
    verdict: error ? "fail" : verdict({ checks }), error, checks, evidence: result?.evidence || {},
    ms: Date.now() - started,
  };
}

function stampNow(d = new Date()) {
  return d.toISOString().replace(/[:]/g, "").replace(/\.\d+Z$/, "Z");
}

function markdown(report) {
  const lines = ["# ToolDrawer proof run " + report.stamp, "",
    "Commit `" + report.commit.slice(0, 12) + "`" + (report.dirty ? " with uncommitted changes" : "") + ". Overall: **" + report.verdict.toUpperCase() + "**.", "",
    "| Proof | Result | Checks | Time | Mutations caught |", "| --- | --- | --- | --- | --- |"];
  for (const r of report.proofs) {
    const m = r.mutations.length ? r.mutations.filter(x => x.caught).length + "/" + r.mutations.length : "not run";
    lines.push(`| ${r.title} | ${r.verdict} | ${r.checks.filter(c => c.pass).length}/${r.checks.length} | ${Math.round(r.ms / 1000)} s | ${m} |`);
  }
  for (const r of report.proofs) {
    lines.push("", "## " + r.title + " — " + r.verdict, "");
    if (r.error) lines.push("Error: " + r.error, "");
    for (const c of r.checks) lines.push(`- ${c.pass ? "PASS" : "FAIL"} ${c.name}: expected ${c.expected}, observed ${c.observed}`);
    for (const m of r.mutations) lines.push(`- Mutation \`${m.id}\` (${m.describe}): proof ${m.verdict}, ${m.caught ? "caught" : "NOT CAUGHT"}${m.error ? " — " + m.error : ""}`);
  }
  return lines.join("\n") + "\n";
}

function parse(argv) {
  const o = { only: null, skip: [], mutate: false, mutateOnly: false, list: false, json: false, timeoutMin: 60 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--only") o.only = argv[++i]?.split(",").filter(Boolean);
    else if (a === "--skip") o.skip = argv[++i]?.split(",").filter(Boolean) || [];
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

export async function main(argv = process.argv.slice(2), { log = console.error, proofDir = PROOF_DIR, outBase = join(ROOT, "dist", "proof") } = {}) {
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

  const stamp = stampNow();
  const outRoot = join(outBase, stamp);
  const report = { v: 1, stamp, started_at: new Date().toISOString(), commit: git(ROOT, "rev-parse", "HEAD"),
    dirty: !!git(ROOT, "status", "--porcelain"),
    mode: o.mutateOnly ? "mutate-only" : o.mutate ? "proof+mutate" : "proof", proofs: [] };
  const timeoutMs = o.timeoutMin * 60000;

  for (const p of chosen) {
    log("proof " + p.id + ": " + p.title);
    const row = { id: p.id, title: p.title, needs: p.needs || [], verdict: "not_run", checks: [], evidence: {}, ms: 0, error: null, mutations: [] };
    if (!o.mutateOnly) {
      Object.assign(row, await runOne(p, { root: ROOT, outDir: join(outRoot, p.id), mutation: null, timeoutMs, log }));
      log("  " + row.verdict.toUpperCase() + " " + row.checks.filter(c => c.pass).length + "/" + row.checks.length + " checks" + (row.error ? " — " + row.error : ""));
      for (const c of row.checks.filter(c => !c.pass)) log("    FAIL " + c.name + ": expected " + c.expected + ", observed " + c.observed);
    }
    if (o.mutate) {
      if (!(p.mutations || []).length) row.mutations.push({ id: "none", describe: "No mutation defined", verdict: "n/a", caught: false, error: "proof defines no mutation" });
      for (const m of p.mutations || []) {
        let scratch = null, res;
        try {
          scratch = (m.patch || []).length ? makeScratch(m) : null;
          res = await runOne(p, { root: scratch || ROOT, outDir: join(outRoot, p.id, "mutation-" + m.id), mutation: m, timeoutMs, log });
        } catch (e) {
          res = { verdict: "error", error: "could not apply mutation: " + String(e.message).split("\n")[0], checks: [] };
        } finally { if (scratch) dropScratch(scratch); }
        // A mutation counts as caught only when the proof ran and reported a failing check. A crash
        // while applying the mutation proves nothing.
        const caught = res.verdict === "fail" && res.checks.some(c => !c.pass);
        row.mutations.push({ id: m.id, describe: m.describe, verdict: res.verdict, caught, error: res.error,
          failed_checks: res.checks.filter(c => !c.pass).map(c => c.name) });
        log("  mutation " + m.id + ": " + (caught ? "caught" : "NOT CAUGHT") + " (" + res.verdict + (res.error ? ", " + res.error : "") + ")");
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
  const keep = join(loopHome(), "proofs");
  mkdirSync(keep, { recursive: true });
  writeFileSync(join(keep, stamp + ".json"), JSON.stringify(report, null, 2) + "\n");
  if (o.json) console.log(JSON.stringify(report, null, 2));
  else console.log(markdown(report));
  log("report: " + join(outRoot, "report.md") + "\ncopy: " + join(keep, stamp + ".json"));
  return report.verdict === "pass" ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
