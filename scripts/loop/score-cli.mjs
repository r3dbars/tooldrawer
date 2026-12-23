#!/usr/bin/env node
// Compare score records for two commits and give a keep or revert verdict.
//
//   npm run score -- compare <base> <head> [--json] [--dir dist/scores] [--budgets file.mjs] [--noise file.json | --no-noise]
//   npm run score -- show [commit] [--json] [--dir dist/scores]
//   npm run score -- noise build|show|missing|budgets|prune ...   (scripts/loop/noise-cli.mjs)
//
// A ref is a commit (full, short or any git ref), a path to a .jsonl file, or either one with
// :clean or :dirty to keep only records from a clean or dirty tree at that commit.
// Exit codes: 0 keep, 1 a regression or a missing value, 2 bad input. See docs/agent-loop.md.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readScores, scoreKey, SCORES_DIR } from "./contracts.mjs";
import { BUDGETS, budgetFor, budgetTolerance, loadBudgets, meets, moveSize } from "./budgets.mjs";
import { loadNoise, median, robustSigma, SPREAD_K, storedSigma } from "./noise.mjs";
import { noiseMain } from "./noise-cli.mjs";

export { median, robustSigma, SPREAD_K };

// Statuses, worst first. regressed and missing fail the comparison.
export const STATUSES = ["regressed", "missing", "new", "changed", "improved", "unchanged"];
export const FAILING = new Set(["regressed", "missing"]);

const latest = rs => rs.reduce((a, b) => (Date.parse(b.at) >= Date.parse(a.at) ? b : a));

// Group records by scoreKey(). Records in one group are repeats of the same measurement.
export function groupScores(records) {
  const groups = new Map();
  for (const r of records) {
    const key = scoreKey(r);
    const g = groups.get(key);
    if (!g) { groups.set(key, { key, records: [r] }); continue; }
    if (g.records[0].unit !== r.unit || g.records[0].better !== r.better)
      throw Error(`Scores for ${key} disagree on unit or direction`);
    g.records.push(r);
  }
  for (const g of groups.values()) {
    const last = latest(g.records);
    const values = g.records.map(r => r.value).filter(v => v !== null);
    Object.assign(g, { check: last.check, tool: last.tool, metric: last.metric, unit: last.unit, better: last.better,
      n: g.records.length, values, median: median(values), sigma: robustSigma(values),
      threshold: last.threshold ?? null, verdict: last.verdict, dirty: g.records.some(r => r.dirty) });
  }
  return groups;
}

const fmtLimit = l => `${l.op} ${l.value}`;

// Why a head group fails on its own: its record threshold or a budget limit. Empty when it passes.
export function headFailures(h, budget) {
  const out = [];
  if (h.median === null) {
    if (h.verdict === "fail") out.push("check failed without a value");
    return out;
  }
  if (h.threshold) { if (!meets(h.median, h.threshold)) out.push("fails threshold " + fmtLimit(h.threshold)); }
  else if (h.verdict === "fail") out.push("check reported fail");
  for (const l of budget?.limits ?? []) if (!meets(h.median, l)) out.push("fails budget " + fmtLimit(l));
  return out;
}

// The sigma one side contributes: its own robust sigma with two or more values at the commit,
// else the stored sigma for its key from the noise table, else null.
export function sideSigma(g, noise) {
  if (!g || g.median === null) return null;
  if (g.values.length >= 2) return { sigma: g.sigma, from: "repeats" };
  const s = storedSigma(noise, g);
  return s ? { sigma: s.sigma, from: "stored", n: s.n, sessions: s.from === "sessions" } : null;
}

// Compare one key. b or h may be undefined when only one side has it.
// tolerance = max(budget, K * sqrt(sb^2 + sh^2)), K = 3. A side with no sigma borrows the other's;
// with none on either side the noise term is 0 and the budget alone applies.
export function compareGroup(b, h, budgets = BUDGETS, noise = null, scope = "compare") {
  const meta = h ?? b;
  if (b && h && b.median !== null && h.median !== null && (b.unit !== h.unit || b.better !== h.better))
    throw Error(`Scores for ${meta.key} disagree on unit or direction`);
  const budget = budgetFor(meta, budgets, scope);
  const row = { key: meta.key, check: meta.check, tool: meta.tool, metric: meta.metric, unit: meta.unit, better: meta.better,
    base: b?.median ?? null, head: h?.median ?? null, delta: null, tolerance: null, status: "unchanged", reason: "",
    n_base: b?.n ?? 0, n_head: h?.n ?? 0, budget: budget?.gate ?? null, sigma_base: null, sigma_head: null, noise: null };
  const done = (status, reason) => Object.assign(row, { status, reason });

  if (!h) return done("missing", "no head record");
  const fails = headFailures(h, budget);
  if (h.median === null) {
    if (b && b.median !== null) return done("missing", "not measured at head");
    return fails.length ? done("regressed", fails.join("; ")) : done("unchanged", "not measured on either side");
  }
  if (!b || b.median === null) return fails.length ? done("regressed", fails.join("; ")) : done("new", b ? "first measured value" : "no base record");

  row.delta = h.median - b.median;
  const sb = sideSigma(b, noise), sh = sideSigma(h, noise);
  const σb = sb?.sigma ?? sh?.sigma ?? null, σh = sh?.sigma ?? sb?.sigma ?? null;
  const spread = σb === null ? 0 : SPREAD_K * Math.hypot(σb, σh);
  Object.assign(row, { sigma_base: σb, sigma_head: σh,
    noise: !sb && !sh ? null : [sb?.from, sh?.from].filter(Boolean).every(f => f === "stored") ? "stored"
      : [sb?.from, sh?.from].filter(Boolean).every(f => f === "repeats") ? "repeats" : "mixed" });
  // A noise budget covers drift; a key stored as exact does not drift, so it never applies there.
  const exact = budget?.gate === "noise" && noise && storedSigma(noise, meta)?.exact;
  const allowed = exact ? 0 : budgetTolerance(budget, b.median);
  row.tolerance = Math.max(allowed, spread);
  if (fails.length) return done("regressed", fails.join("; ") + (b.median !== null && headFailures(b, budget).length ? " (base failed too)" : ""));
  const eps = 1e-9 * Math.max(1, Math.abs(b.median), Math.abs(h.median));
  const why = row.noise && spread >= allowed ? (row.noise === "stored" ? "within stored noise" : "within noise") : "within budget";
  if (moveSize(b.median, h.median, meta.unit) <= row.tolerance + eps) return done("unchanged", why);
  if (meta.better === "none") return done("changed", "no better direction");
  const better = meta.better === "higher" ? row.delta > 0 : row.delta < 0;
  return done(better ? "improved" : "regressed", better ? "" : "beyond tolerance");
}

export function compareScores(baseRecords, headRecords, { budgets = BUDGETS, noise = null } = {}) {
  const B = groupScores(baseRecords), H = groupScores(headRecords);
  const keys = [...new Set([...B.keys(), ...H.keys()])];
  const rows = keys.map(k => compareGroup(B.get(k), H.get(k), budgets, noise))
    .sort((x, y) => STATUSES.indexOf(x.status) - STATUSES.indexOf(y.status) || x.key.localeCompare(y.key));
  const counts = Object.fromEntries(STATUSES.map(s => [s, rows.filter(r => r.status === s).length]));
  const verdict = rows.some(r => FAILING.has(r.status)) ? "revert" : "keep";
  return { verdict, counts, rows };
}

// Resolve a ref to { dir, commit, dirty } where dir/commit.jsonl holds its records.
export function resolveRef(ref, { dir = SCORES_DIR, cwd = process.cwd() } = {}) {
  let dirty = null;
  const m = /^(.+):(clean|dirty)$/.exec(ref);
  if (m) { ref = m[1]; dirty = m[2] === "dirty"; }
  if (ref.endsWith(".jsonl")) {
    if (!existsSync(ref)) throw Error("No scores file " + ref);
    return { dir: dirname(ref), commit: basename(ref, ".jsonl"), dirty };
  }
  if (existsSync(join(dir, ref + ".jsonl"))) return { dir, commit: ref, dirty };
  try {
    const sha = execFileSync("git", ["rev-parse", "--verify", "--quiet", ref + "^{commit}"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (sha && existsSync(join(dir, sha + ".jsonl"))) return { dir, commit: sha, dirty };
    if (sha) ref = sha;
  } catch { /* not a git ref; try a file prefix */ }
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".jsonl") && f.startsWith(ref)) : [];
  if (files.length === 1) return { dir, commit: basename(files[0], ".jsonl"), dirty };
  if (files.length > 1) throw Error(`Ambiguous ref ${ref}: ${files.length} score files match`);
  throw Error(`No scores for ${ref} in ${dir}`);
}

export function loadRef(ref, opts) {
  const r = resolveRef(ref, opts);
  const records = readScores({ commit: r.commit, dir: r.dir }).filter(s => r.dirty === null || s.dirty === r.dirty);
  if (!records.length) throw Error(`No scores for ${ref}${r.dirty === null ? "" : " from a " + (r.dirty ? "dirty" : "clean") + " tree"}`);
  return { ref, ...r, records };
}

const num = v => v === null || v === undefined ? "-" : Number.isInteger(v) ? String(v) : Math.abs(v) >= 1000 ? v.toFixed(0) : String(+v.toPrecision(4));
const signed = v => v === null ? "-" : (v > 0 ? "+" : "") + num(v);
const table = (head, rows) => {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => String(r[i]).length)));
  return [head, ...rows].map(r => r.map((c, i) => i === r.length - 1 ? c : String(c).padEnd(w[i])).join("  ").trimEnd()).join("\n");
};

export function formatComparison(result, base, head) {
  const lines = [`Scores  base ${base.commit.slice(0, 10)} (${base.records.length} records)  head ${head.commit.slice(0, 10)} (${head.records.length} records)`, ""];
  lines.push(table(["status", "key", "base", "head", "delta", "tolerance", "sigma", "note"],
    result.rows.map(r => [r.status, r.key, num(r.base), num(r.head), signed(r.delta), num(r.tolerance),
      r.noise ? num(Math.max(r.sigma_base, r.sigma_head)) + " " + r.noise : "-", r.reason])));
  const summary = STATUSES.filter(s => result.counts[s]).map(s => `${result.counts[s]} ${s}`).join(", ");
  lines.push("", `Verdict: ${result.verdict.toUpperCase()}  (${summary || "no scores"})`);
  return lines.join("\n");
}

export function showRows(records) {
  return [...groupScores(records).values()].sort((a, b) => a.key.localeCompare(b.key)).map(g => ({
    key: g.key, n: g.n, value: g.median, spread: g.sigma, unit: g.unit, better: g.better,
    verdict: g.verdict, threshold: g.threshold, dirty: g.dirty,
  }));
}

function parse(argv) {
  const opts = { json: false, dir: SCORES_DIR, budgets: null, noise: undefined }, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--no-noise") opts.noise = null;
    else if (a === "--dir" || a === "--budgets" || a === "--noise") { if (!argv[i + 1]) throw Error(a + " needs a value"); opts[a.slice(2)] = argv[++i]; }
    else if (/^--(dir|budgets|noise)=/.test(a)) { const [k, v] = a.slice(2).split("="); opts[k] = v; }
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else pos.push(a);
  }
  return { cmd: pos[0], args: pos.slice(1), opts };
}

const USAGE = `usage: npm run score -- compare <base> <head> [--json] [--dir dist/scores] [--budgets file.mjs] [--noise file.json | --no-noise]
       npm run score -- show [commit] [--json] [--dir dist/scores]
       npm run score -- noise build|show|missing|budgets|prune [--json]`;

export async function main(argv, { log = console.log, error = console.error } = {}) {
  if (argv[0] === "noise") return noiseMain(argv.slice(1), { log, error });
  let parsed;
  try { parsed = parse(argv); } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  const { cmd, args, opts } = parsed;
  try {
    if (cmd === "compare") {
      if (args.length !== 2) { error(USAGE); return 2; }
      const budgets = await loadBudgets(opts.budgets);
      const noise = opts.noise === null ? null : loadNoise(opts.noise);
      const base = loadRef(args[0], opts), head = loadRef(args[1], opts);
      const result = compareScores(base.records, head.records, { budgets, noise });
      if (opts.json) log(JSON.stringify({
        noise: noise ? { file: opts.noise ?? "scripts/loop/noise.json", keys: Object.keys(noise.entries).length } : null,
        base: { ref: base.ref, commit: base.commit, records: base.records.length },
        head: { ref: head.ref, commit: head.commit, records: head.records.length }, ...result }, null, 2));
      else log(formatComparison(result, base, head));
      return result.verdict === "keep" ? 0 : 1;
    }
    if (cmd === "show") {
      if (args.length > 1) { error(USAGE); return 2; }
      const set = loadRef(args[0] ?? "HEAD", opts);
      const rows = showRows(set.records);
      if (opts.json) log(JSON.stringify({ ref: set.ref, commit: set.commit, records: set.records.length, rows }, null, 2));
      else log(`Scores  ${set.commit.slice(0, 10)} (${set.records.length} records)\n\n` + table(["key", "n", "value", "unit", "verdict", "threshold"],
        rows.map(r => [r.key + (r.dirty ? " *" : ""), r.n, num(r.value), r.unit, r.verdict, r.threshold ? fmtLimit(r.threshold) : "-"])));
      return 0;
    }
    error(USAGE);
    return 2;
  } catch (e) {
    error(e.message);
    return 2;
  }
}

function isMain() {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

// No top-level await: release-scores.mjs imports this module, and `noise missing` imports that one
// while main runs, so this module must finish evaluating first.
if (isMain()) main(process.argv.slice(2)).then(code => { process.exitCode = code; });
