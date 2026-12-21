#!/usr/bin/env node
// The loop ledger: where every field finding and hill-climb target is, and what it waits on.
//
//   npm run loop:ledger -- list [--status s] [--kind finding|target] [--json]
//   npm run loop:ledger -- show <id> [--json]
//   npm run loop:ledger -- sync [--json] [--no-fetch] [--scores-dir dist/scores]
//   npm run loop:ledger -- set <id> <status> [--ref <ref>] [--pr <n>] [--note "<text>"]
//   npm run loop:ledger -- track <target-id> [--check c --metric m [--tool t] [--better higher|lower]] [--base <sha>]
//
// One JSONL file, one line per entry, in $TOOLDRAWER_LOOP_HOME (default ~/.local/share/tooldrawer-loop).
// Every write takes a short lock, rereads the file, applies its change and replaces the file with a
// rename, so loop:triage, loop:fix, loop:auto and sync running at once never lose an update.
// `sync` only reads GitHub and Git: `gh pr view`, `git fetch --tags`, `git tag --contains`.
//
// Entries hold labels, shas, tags, counts and times only. See docs/agent-loop.md ("Ledger").
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync,
  writeFileSync, writeSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import os from "node:os";
import { LABEL, BETTER, SCORES_DIR } from "./contracts.mjs";

export const LEDGER_VERSION = 1;
// Lifecycle order. verified_in_field ends a field finding, verified ends a test-side score target.
export const STATUSES = ["open", "brief_written", "fix_pr_open", "merged", "released", "verified_in_field", "verified",
  "reverted", "wont_fix"];
export const KINDS = ["finding", "target"];
export const DONE = ["verified_in_field", "verified", "wont_fix"];
// Statuses earlier ledgers wrote, and what they mean now.
export const LEGACY = { fixed_pending_release: "merged" };
export const ACTORS = ["triage", "fix", "sync", "manual", "auto", "migrate"];
export const PR_BASE = "dev";
export const RELEASE_TAGS = "live-*";
export const MAX_FIX_RUNS = 20;

// Allowed moves. A finding that regresses again after its fix shipped goes back to open or
// brief_written (triage reopens it); a closed-unmerged pull request goes back to brief_written.
export const TRANSITIONS = {
  open: ["brief_written", "fix_pr_open", "merged", "reverted", "wont_fix"],
  brief_written: ["open", "fix_pr_open", "merged", "reverted", "wont_fix"],
  reverted: ["open", "brief_written", "fix_pr_open", "merged", "wont_fix"],
  fix_pr_open: ["brief_written", "merged", "reverted", "wont_fix"],
  merged: ["released", "open", "brief_written", "wont_fix"],
  released: ["verified_in_field", "verified", "open", "brief_written", "wont_fix"],
  verified_in_field: ["open", "brief_written"],
  verified: ["open", "brief_written"],
  wont_fix: ["open", "brief_written"],
};
export const canMove = (from, to) => !!TRANSITIONS[from]?.includes(to);

// What an entry waits on, by status. `null` means nothing: it is finished.
export function waitingOn(e) {
  switch (e.status) {
    case "open": return e.kind === "target" ? "fixer" : "brief";
    case "brief_written": case "reverted": return "fixer";
    case "fix_pr_open": return "owner review";
    case "merged": return "release";
    case "released": return e.kind === "target" ? "scores" : "field window";
    default: return null;
  }
}

export function ledgerHome(env = process.env) {
  return env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop");
}
export const ledgerPath = (env = process.env) => join(ledgerHome(env), "ledger.jsonl");
// The last field window triage judged, so sync can verify field findings without pulling telemetry.
export const fieldWindowPath = ledger => join(dirname(ledger), "field-window.json");
// v2 adds `still`: findings the window still reported as new or persistent. A v1 window cannot say
// whether a fixed finding is still firing, so sync does not verify from one.
// v3 records positive evidence for sources whose readers suppress quiet or stable cohorts.
export const FIELD_WINDOW_VERSION = 3;
export const needsImprovement = e => e.source === "diagnostics" || e.source === "sentry" || e.id.startsWith("diag.") || e.id.startsWith("sentry-issue-");
// Which source a finding came from: the edge readers set their own; every other source is a
// section of the PostHog report.
export const originOf = source => source === "sentry" ? "sentry" : source === "edge" ? "cloudflare" : "posthog";

// ---- Validation ----

const SHA = /^[0-9a-f]{7,40}$/;
// A ref is evidence: pr#12, merge:<sha>, commit:<sha>, a live-* tag, window:<from>/<to>, scores:<sha>, revert:<step>.
export const REF = /^[A-Za-z0-9#:@._/+-]{1,200}$/;
// A note is a short fixed text the loop wrote itself, never user text or an error message.
export const NOTE = /^[A-Za-z0-9 _.:/=@,%+#()'-]{1,200}$/;
const isIso = v => typeof v === "string" && !Number.isNaN(Date.parse(v));

export function validateEntry(e) {
  const bad = why => { throw Error(`Invalid ledger entry ${e?.id ?? "?"}: ${why}`); };
  if (!e || typeof e !== "object") bad("not an object");
  if (e.v !== LEDGER_VERSION) bad("v must be " + LEDGER_VERSION);
  if (!LABEL.test(e.id || "")) bad("id must be a label");
  if (!STATUSES.includes(e.status)) bad("unknown status " + e.status);
  if (!KINDS.includes(e.kind)) bad("kind must be finding or target");
  if (e.pr != null && !(Number.isInteger(e.pr) && e.pr > 0)) bad("pr must be a number");
  for (const k of ["fix_commit", "merge_commit", "base_commit", "release_commit", "verified_commit"]) if (e[k] != null && !SHA.test(e[k])) bad(k + " must be a sha");
  for (const k of ["first_seen", "last_seen", "merged_at", "release_at", "verified", "reopened", "marked", "updated"])
    if (e[k] != null && !isIso(e[k])) bad(k + " must be an ISO time");
  if (e.release != null && !REF.test(e.release)) bad("release must be a tag");
  if (!Array.isArray(e.history)) bad("history must be a list");
  for (const h of e.history) {
    if (!STATUSES.includes(h?.status) || !isIso(h.at) || !REF.test(h.ref || "")) bad("history items need status, at and ref");
    if (h.by != null && !ACTORS.includes(h.by)) bad("history.by must be one of " + ACTORS.join(", "));
    if (h.note != null && !NOTE.test(h.note)) bad("history.note must be a short fixed text");
  }
  if (e.target != null) {
    const t = e.target;
    if (!LABEL.test(t.check || "") || !LABEL.test(t.metric || "") || (t.tool != null && !LABEL.test(t.tool))) bad("target needs check and metric labels");
    if (t.better != null && !BETTER.includes(t.better)) bad("target.better must be one of " + BETTER.join(", "));
  }
  return e;
}

// ---- Reading and migration ----

// A reason the ledger prints for a line it cannot read: plain characters only, never the line itself.
const reasonText = m => String(m).replace(/^Invalid ledger entry [^:]*: /, "").replace(/[^A-Za-z0-9 _.:,()/#=+@-]/g, " ")
  .replace(/\s+/g, " ").trim().slice(0, 120) || "invalid";
const asPr = v => typeof v === "string" && /^#?\d{1,9}$/.test(v) ? Number(v.replace("#", "")) : v;

// Bring a record an earlier ledger wrote to today's shape. Returns { entry } or { reason }.
// Known older shapes:
//   - no `v` (the first triage ledger) or no `kind` (inferred: a score target has source "score",
//     a target.* id or a target);
//   - status fixed_pending_release (now merged, its fix_commit becoming merge_commit), also in history;
//   - no `history` (one migrate item is made from the record's own times);
//   - `target` as a bare catalog id string (loop:auto before the integrator): it becomes target_id,
//     and sync reads check and metric from scripts/loop/targets.mjs;
//   - a single `fix_run` and no `fix_runs`;
//   - `pr` as "12" or "#12".
export function migrateRecord(r) {
  const why = reason => ({ reason });
  if (!r || typeof r !== "object" || Array.isArray(r)) return why("not an object");
  const v = r.v ?? LEDGER_VERSION;
  if (v !== LEDGER_VERSION) return why(typeof v === "number" && v > LEDGER_VERSION ? `written by a newer ledger (v${v})` : "unknown ledger version");
  if (!LABEL.test(r.id || "")) return why("id is not a label");
  const legacy = LEGACY[r.status];
  const status = legacy ?? r.status;
  if (!STATUSES.includes(status)) return why(typeof r.status === "string" && LABEL.test(r.status) ? "unknown status " + r.status : "no status");
  const e = { ...r, v: LEDGER_VERSION, status };
  if (typeof e.target === "string") {
    if (LABEL.test(e.target)) e.target_id ??= e.target;
    delete e.target;
  }
  e.kind = KINDS.includes(r.kind) ? r.kind : r.source === "score" || r.id.startsWith("target.") || e.target_id || e.target ? "target" : "finding";
  if (!Array.isArray(e.history)) {
    const at = [r.marked, r.verified, r.reopened, r.last_seen, r.first_seen, r.updated].find(isIso) ?? new Date(0).toISOString();
    e.history = [{ status, at, ref: legacy ? "legacy:" + r.status : "legacy", by: "migrate" }];
  } else e.history = e.history.map(h => h && typeof h === "object" && LEGACY[h.status]
    ? { ...h, status: LEGACY[h.status], ref: REF.test(h.ref || "") ? h.ref : "legacy:" + h.status } : h);
  if (legacy && r.fix_commit && !e.merge_commit) e.merge_commit = r.fix_commit;
  if (r.fix_run && typeof r.fix_run === "object" && !Array.isArray(e.fix_runs)) e.fix_runs = [r.fix_run];
  e.pr = asPr(e.pr);
  if (e.pr == null) delete e.pr;
  try { return { entry: validateEntry(e) }; } catch (err) { return why(reasonText(err.message)); }
}

// Today's shape, or null when the record cannot be read (see migrateRecord for why).
export const migrate = r => migrateRecord(r).entry ?? null;

// Read every line. Lines are JSON records; when an id repeats (older append-only ledgers), the last
// readable line wins. A line that cannot be read (not JSON, or a shape no migration knows) is never
// dropped: it comes back in `unreadable` as { line, id, reason, raw }, and updateLedger writes it back
// verbatim. An unreadable line that a later readable line of the same id supersedes is history, like
// any older duplicate.
export function scanLedger(file) {
  const entries = new Map(), unreadable = [], at = new Map();
  if (!existsSync(file)) return { entries, unreadable, present: false };
  readFileSync(file, "utf8").split("\n").forEach((raw, i) => {
    if (!raw.trim()) return;
    let r;
    try { r = JSON.parse(raw); } catch { unreadable.push({ line: i + 1, id: null, reason: "not JSON", raw }); return; }
    const m = migrateRecord(r);
    const id = typeof r?.id === "string" && LABEL.test(r.id) ? r.id : null;
    if (m.entry) { entries.set(m.entry.id, m.entry); at.set(m.entry.id, i + 1); }
    else unreadable.push({ line: i + 1, id, reason: m.reason, raw });
  });
  const kept = unreadable.filter(u => !(u.id && at.get(u.id) > u.line));
  return { entries, unreadable: kept, present: true };
}

// Every readable entry by id.
export const readLedger = file => scanLedger(file).entries;

// The error for an id with no readable entry, naming a kept line this version cannot read.
export function noEntry(file, id) {
  const u = scanLedger(file).unreadable.findLast(x => x.id === id);
  return Error(u ? `${id} is kept on line ${u.line} but cannot be read (${u.reason}); it is left as it is` : "No ledger entry for " + id);
}

// ---- Locked, atomic writes ----

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

// A lock is the directory <ledger>.lock holding an `owner` file. It is held for milliseconds: read,
// change, write, rename. A lock whose owner process is gone, or older than staleMs, is taken over.
export function acquireLock(file, { timeoutMs = 15000, staleMs = 30000, pollMs = 5 } = {}) {
  const lock = file + ".lock";
  mkdirSync(dirname(file), { recursive: true });
  const me = { pid: process.pid, host: os.hostname(), at: new Date().toISOString() };
  const deadline = Date.now() + timeoutMs;
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      writeFileSync(join(lock, "owner"), JSON.stringify(me));
      return () => rmSync(lock, { recursive: true, force: true });
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    let stale = false;
    try {
      const age = Date.now() - statSync(lock).mtimeMs;
      let owner = null;
      try { owner = JSON.parse(readFileSync(join(lock, "owner"), "utf8")); } catch { /* being written */ }
      stale = age > staleMs || (owner && owner.host === me.host && !alive(owner.pid) && age > 50);
    } catch { /* released meanwhile */ }
    if (stale) {
      // Move it aside first: only one process wins the rename, so two takers never both remove it.
      const aside = `${lock}.stale-${process.pid}-${tries}`;
      try { renameSync(lock, aside); rmSync(aside, { recursive: true, force: true }); } catch { /* someone else took it */ }
      continue;
    }
    if (Date.now() > deadline) throw Error("Ledger is locked by another process: " + lock);
    sleep(pollMs + Math.floor(Math.random() * pollMs));
  }
}

export function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const fd = openSync(tmp, "w");
  try { writeSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
}

const order = e => [STATUSES.indexOf(e.status), e.id];
const byLifecycle = (a, b) => order(a)[0] - order(b)[0] || a.id.localeCompare(b.id);
const clean = o => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };

// Run fn(entries) under the lock on a fresh read, then write every entry back in one rename.
// fn mutates the Map (set or delete) and returns any value.
export function updateLedger(file, fn, lockOpts) {
  const release = acquireLock(file, lockOpts);
  try {
    const { entries, unreadable } = scanLedger(file);
    const out = fn(entries);
    const list = [...entries.values()].map(e => validateEntry(clean(e))).sort(byLifecycle);
    // Lines this version cannot read go back exactly as they were, after the entries.
    const lines = [...list.map(e => JSON.stringify(e)), ...unreadable.map(u => u.raw)];
    writeAtomic(file, lines.join("\n") + (lines.length ? "\n" : ""));
    return out;
  } finally { release(); }
}

// ---- Transitions ----

// A new entry. Findings come from triage; targets from `track` or loop:auto.
export function newEntry({ id, kind = "finding", now = new Date(), by = "manual", ref = "created", ...rest }) {
  const at = now.toISOString();
  return clean({ v: LEDGER_VERSION, id, kind, status: "open", ...rest, history: [{ status: "open", at, ref, by }], updated: at });
}

// Move one entry (pure). Refuses moves TRANSITIONS does not allow. Moving to the status an entry
// already has only applies the patch.
export function applyTransition(e, status, ref, { now = new Date(), by = "manual", note, patch = {} } = {}) {
  if (!STATUSES.includes(status)) throw Error("Unknown status " + status);
  if (!REF.test(ref || "")) throw Error("A transition needs evidence: a ref such as pr#12, merge:<sha>, a live-* tag or window:<from>/<to>");
  if (note != null && !NOTE.test(note)) throw Error("A note must be a short fixed text");
  if (status === "verified_in_field" && e.kind !== "finding") throw Error("Only a field finding is verified_in_field; a target is verified");
  if (status === "verified" && e.kind !== "target") throw Error("Only a score target is verified; a field finding is verified_in_field");
  const at = now.toISOString();
  if (e.status === status) return clean({ ...e, ...patch, updated: at });
  if (!canMove(e.status, status)) throw Error(`${e.id}: cannot move from ${e.status} to ${status}`);
  return clean({ ...e, ...patch, status, updated: at, history: [...e.history, clean({ status, at, ref, by, note })] });
}

// Move an entry in the ledger file. `from`, when given, is a compare-and-set guard: the move only
// happens while the entry is still in that status (sync uses it so a slow read never overwrites a
// newer change). Returns the entry, or null when the guard did not hold.
export function transition(file, id, status, ref, { from, ...opts } = {}) {
  return updateLedger(file, entries => {
    const e = entries.get(id);
    if (!e) throw noEntry(file, id);
    if (from && ![from].flat().includes(e.status)) return null;
    const next = applyTransition(e, status, ref, opts);
    entries.set(id, next);
    return next;
  });
}

// Record one loop:fix run. keep with a pull request moves the entry to fix_pr_open; revert moves it
// to reverted. broken and interrupted (a signal, a crash or a kill stopped the run before a verdict,
// scripts/loop/runs.mjs) leave the status alone. The run is kept either way.
export const FIX_VERDICTS = ["keep", "revert", "broken", "interrupted"];
// Verdicts whose reason is kept: the gate's fixed text, or the signal that stopped the run. A broken
// run's reason can hold error text, so it is never kept.
const KEEP_REASON = ["revert", "interrupted"];
export function recordFixRun({ ledger, id, run, now = new Date() }) {
  if (!FIX_VERDICTS.includes(run?.verdict)) throw Error("Fix verdict must be one of " + FIX_VERDICTS.join(", "));
  return updateLedger(ledger, entries => {
    const prev = entries.get(id);
    if (!prev) throw Error("No ledger entry for " + id);
    const { reason, ...rest } = run;
    const fixRun = clean({ at: now.toISOString(), ...rest, ...(KEEP_REASON.includes(run.verdict) && reason && NOTE.test(reason) && { reason }) });
    let e = { ...prev, fix_run: fixRun, fix_runs: [...(prev.fix_runs ?? []), fixRun].slice(-MAX_FIX_RUNS) };
    const opts = { now, by: "fix" };
    if (run.verdict === "keep" && Number.isInteger(run.pr) && canMove(e.status, "fix_pr_open"))
      e = applyTransition(e, "fix_pr_open", "pr#" + run.pr, { ...opts, patch: { pr: run.pr, ...(run.base && SHA.test(run.base) && { base_commit: run.base }) } });
    else if (run.verdict === "revert" && canMove(e.status, "reverted"))
      e = applyTransition(e, "reverted", "revert:" + (LABEL.test(run.step || "") ? run.step : "gate"), { ...opts, note: fixRun.reason });
    entries.set(id, e);
    return e;
  });
}

// Register or refresh a hill-climb score target that loop:auto picked and briefed, so loop:fix runs
// on it like a field finding. The entry is kind "target" with source "score", the catalog id in
// target_id and the score it reads in target. A new, open, reverted (loop:auto waited out its
// cooldown) or verified (climbing further) entry moves to brief_written; an entry with a pull request
// open, or merged or released and not yet verified, keeps its status.
export function recordScoreTarget({ ledger, id, target_id, target, severity = "medium", brief, now = new Date() }) {
  if (!LABEL.test(id || "")) throw Error("Expected a target id label");
  const t = clean({ check: target?.check, metric: target?.metric, tool: target?.tool ?? undefined, better: target?.better });
  const stamp = now.toISOString();
  return updateLedger(ledger, entries => {
    const prev = entries.get(id) ?? newEntry({ id, kind: "target", now, by: "auto", ref: "target:" + (target_id ?? id), first_seen: stamp });
    const patch = clean({ source: "score", target_id: target_id ?? undefined, target: t, metric: t.metric, severity, last_seen: stamp,
      brief: brief ?? undefined });
    const e = ["open", "reverted", "verified"].includes(prev.status) ? applyTransition(prev, "brief_written", "brief:" + id, { now, by: "auto", patch })
      : clean({ ...prev, ...patch, updated: stamp });
    validateEntry(e);
    entries.set(id, e);
    return e;
  });
}

// ---- Facts for sync: read-only GitHub and Git ----

export function defaultFacts({ cwd = process.cwd(), scoresDir = SCORES_DIR, store, fetch = true } = {}) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const tryGit = (...args) => { try { return git(...args); } catch { return null; } };
  let fetched = !fetch;
  const storeDir = store ?? join(ledgerHome(), "scores");
  return {
    fetchTags() {
      if (fetched) return true;
      fetched = true;
      const r = spawnSync("git", ["fetch", "--quiet", "--tags", "origin"], { cwd, encoding: "utf8", timeout: 120000 });
      return r.status === 0;
    },
    pr(n) {
      const r = spawnSync("gh", ["pr", "view", String(n), "--json", "number,state,mergedAt,mergeCommit,baseRefName"],
        { cwd, encoding: "utf8", timeout: 60000 });
      if (r.status !== 0) throw Error(`gh pr view ${n} failed`);
      return JSON.parse(r.stdout);
    },
    release(sha) {
      const out = tryGit("tag", "--contains", sha, "--list", RELEASE_TAGS, "--format=%(creatordate:iso-strict) %(refname:short)");
      if (!out) return null;
      const tags = out.split("\n").filter(Boolean).map(l => { const [at, tag] = l.split(" "); return { at: new Date(at).toISOString(), tag }; })
        .filter(t => !Number.isNaN(Date.parse(t.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      if (!tags[0]) return null;
      return { ...tags[0], commit: tryGit("rev-parse", tags[0].tag + "^{commit}") };
    },
    resolve: ref => tryGit("rev-parse", "--verify", "--quiet", ref + "^{commit}"),
    parent: sha => tryGit("rev-parse", "--verify", "--quiet", sha + "^1"),
    isAncestor: (a, b) => spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd }).status === 0,
    // On dev: reachable from origin/dev (or the local dev branch when there is no remote).
    onDev: sha => ["origin/" + PR_BASE, PR_BASE].some(b => tryGit("rev-parse", "--verify", "--quiet", b) &&
      spawnSync("git", ["merge-base", "--is-ancestor", sha, b], { cwd }).status === 0),
    scoreCommits() {
      const shas = new Set();
      for (const dir of [scoresDir, storeDir]) if (existsSync(dir))
        for (const f of readdirSync(dir)) if (/^[0-9a-f]{7,40}\.jsonl$/.test(f)) shas.add(f.slice(0, -6));
      return [...shas];
    },
    async scores(commit) {
      const { loadScores } = await import("./history.mjs");
      return loadScores(commit, { dist: scoresDir, store: storeDir });
    },
    fieldWindow(ledger) {
      try { return JSON.parse(readFileSync(fieldWindowPath(ledger), "utf8")); } catch { return null; }
    },
  };
}

// Score records that measure the target: same check, metric and tool (a target without a tool is app-wide).
const matches = t => r => r.check === t.check && r.metric === t.metric && (r.tool ?? null) === (t.tool ?? null);

// Is a target verified at commit `head` against `base`? Every matching key passes its own threshold
// and budget limits, and score compare finds no regression or missing value.
export async function judgeTarget(t, base, head, facts) {
  const { compareScores, groupScores, headFailures } = await import("./score-cli.mjs");
  const { budgetFor, BUDGETS } = await import("./budgets.mjs");
  const h = (await facts.scores(head)).filter(matches(t));
  if (!h.length) return { ok: false, why: "no scores for the target at " + head.slice(0, 10) };
  const fails = [...groupScores(h).values()].flatMap(g => headFailures(g, budgetFor(g, BUDGETS)).map(f => g.key + " " + f));
  if (t.threshold && [...groupScores(h).values()].some(g => g.median == null || !(t.threshold.op === ">=" ? g.median >= t.threshold.value : g.median <= t.threshold.value)))
    fails.push("misses the target threshold");
  if (fails.length) return { ok: false, why: "fails threshold at " + head.slice(0, 10) };
  const b = base ? (await facts.scores(base)).filter(matches(t)) : [];
  if (!b.length) return { ok: false, why: "no scores for the target at the pre-fix base" + (base ? " " + base.slice(0, 10) : "") };
  const c = compareScores(b, h);
  if (c.verdict !== "keep") return { ok: false, why: `score compare: ${c.counts.regressed} regressed, ${c.counts.missing} missing` };
  return { ok: true, counts: c.counts };
}

const short = s => s ? s.slice(0, 10) : s;

// Advance every entry from facts. Facts are read without the lock; each move is applied with a
// compare-and-set on the status it was judged in. Returns { moves, notes, errors }.
export async function syncLedger({ ledger = ledgerPath(), facts = defaultFacts(), now = new Date(), targets = {} } = {}) {
  const snapshot = readLedger(ledger);
  const moves = [], notes = [], errors = [];
  const move = (id, from, status, ref, patch = {}, note) => {
    const r = transition(ledger, id, status, ref, { from, now, by: "sync", patch, note });
    if (r) moves.push({ id, from, to: status, ref });
    return r;
  };
  if ([...snapshot.values()].some(e => e.status === "merged" || e.status === "fix_pr_open") && !facts.fetchTags())
    notes.push("git fetch --tags failed; release lookups use local tags");
  const window = facts.fieldWindow(ledger);

  for (let e of snapshot.values()) {
    try {
      if (e.status === "fix_pr_open" && e.pr) {
        const pr = facts.pr(e.pr);
        if (pr.state === "MERGED" && pr.baseRefName === PR_BASE && pr.mergeCommit?.oid) {
          e = move(e.id, "fix_pr_open", "merged", "merge:" + pr.mergeCommit.oid,
            { merge_commit: pr.mergeCommit.oid, fix_commit: pr.mergeCommit.oid, merged_at: new Date(pr.mergedAt || now).toISOString() }) ?? e;
        } else if (pr.state === "MERGED") notes.push(`${e.id}: pr#${e.pr} merged into ${pr.baseRefName}, not ${PR_BASE}; left at fix_pr_open`);
        else if (pr.state === "CLOSED") { move(e.id, "fix_pr_open", "brief_written", `pr#${e.pr}`, { pr: undefined }, "closed without merging"); continue; }
      }
      if (e.status === "merged") {
        const sha = e.merge_commit ?? e.fix_commit;
        const rel = sha && facts.release(sha);
        if (rel) e = move(e.id, "merged", "released", rel.tag,
          clean({ release: rel.tag, release_at: rel.at, release_commit: rel.commit ?? undefined })) ?? e;
      }
      if (e.status === "released" && e.kind === "finding") {
        const from = window && Date.parse(window.window?.from);
        if (!window || Number.isNaN(from)) notes.push(`${e.id}: no field window judged yet; run npm run loop:triage`);
        else if (from < Date.parse(e.release_at)) notes.push(`${e.id}: the last field window began before ${e.release}`);
        else if ((window.regressed ?? []).includes(e.id)) notes.push(`${e.id}: still regressed after ${e.release}; npm run loop:triage reopens it`);
        else if (!Array.isArray(window.still)) notes.push(`${e.id}: the last field window does not say what is still reported; run npm run loop:triage`);
        else if (window.still.includes(e.id)) notes.push(`${e.id}: still reported after ${e.release}, so it is not verified`);
        else if (Array.isArray(window.sources) && !window.sources.includes(originOf(e.source)))
          notes.push(`${e.id}: its source (${originOf(e.source)}) did not run in the last field window`);
        else if (needsImprovement(e) && (window.v !== FIELD_WINDOW_VERSION || !Array.isArray(window.improved) ||
          !window.improved.includes(e.id) || !Array.isArray(window.sources) || !window.sources.includes(originOf(e.source))))
          notes.push(`${e.id}: insufficient evidence of improvement in the last field window`);
        else move(e.id, "released", "verified_in_field", `window:${window.window.from}/${window.window.to}`, { verified: now.toISOString() });
      }
      if (e.status === "released" && e.kind === "target") {
        const t = { ...(e.target ?? {}), ...(targets[e.target_id ?? e.id] ?? {}) };
        if (!t.check || !t.metric) { notes.push(`${e.id}: no check and metric to verify`); continue; }
        const relCommit = e.release_commit ?? facts.resolve(e.release);
        const base = e.base_commit ?? (e.merge_commit && facts.parent(e.merge_commit));
        // The release commit itself first, then any later dev commit with stored scores that contains it.
        const same = c => relCommit && (relCommit.startsWith(c) || c.startsWith(relCommit));
        const heads = facts.scoreCommits().filter(c => relCommit && (same(c) || facts.isAncestor(relCommit, c) && facts.onDev(c)))
          .sort((a, b) => same(b) - same(a));
        let first = null, verified = false;
        for (const h of heads) {
          const verdict = await judgeTarget(t, base, h, facts);
          if (verdict.ok) { verified = !!move(e.id, "released", "verified", "scores:" + h, { verified: now.toISOString(), verified_commit: h }); break; }
          first ??= verdict;
        }
        if (!verified) notes.push(`${e.id}: ${first?.why ?? "no stored scores at " + short(relCommit) + " or a later dev commit"}`);
      }
    } catch (err) { errors.push(`${e.id}: ${err.message}`); }
  }
  return { moves, notes, errors };
}

// ---- Listing ----

const HOUR = 3600000;
export const sinceOf = e => e.history.at(-1)?.at ?? e.updated ?? e.first_seen;

// One row per entry: the fields the status page reads (documented in docs/agent-loop.md).
export function row(e, now = new Date()) {
  const since = sinceOf(e), last = e.history.at(-1);
  return clean({
    id: e.id, kind: e.kind, status: e.status, waiting_on: waitingOn(e), since,
    age_hours: since ? Math.max(0, Math.round((now - Date.parse(since)) / HOUR)) : null,
    pr: e.pr ?? undefined, merge_commit: e.merge_commit ?? undefined, release: e.release ?? undefined,
    metric: e.metric ?? e.target?.metric ?? undefined, tool: e.cohort?.tool ?? e.target?.tool ?? undefined,
    severity: e.severity ?? undefined, ref: last?.ref, by: last?.by, fix_runs: (e.fix_runs ?? []).length,
    last_fix: e.fix_run ? clean({ verdict: e.fix_run.verdict, step: e.fix_run.step, at: e.fix_run.at }) : undefined,
  });
}

export function listEntries(ledger, { status, kind, now = new Date() } = {}) {
  return [...readLedger(ledger).values()].sort(byLifecycle)
    .filter(e => (!status || e.status === status) && (!kind || e.kind === kind)).map(e => row(e, now));
}

// Lines the ledger keeps but cannot read, for list and loop:status: line number, id when it has one,
// and the reason. Never the line itself.
export function unreadableLines(ledger) {
  return scanLedger(ledger).unreadable.map(({ line, id, reason }) => clean({ line, id: id ?? undefined, reason }));
}

const age = h => h == null ? "-" : h < 48 ? h + "h" : Math.round(h / 24) + "d";
export function formatList(rows, unreadable = []) {
  if (!rows.length && !unreadable.length) return "No ledger entries.";
  const head = ["status", "id", "kind", "age", "waiting on", "pr", "ref"];
  const cells = [...rows.map(r => [r.status, r.id, r.kind, age(r.age_hours), r.waiting_on ?? "done", r.pr ? "#" + r.pr : "-", r.ref ?? "-"]),
    ...unreadable.map(u => ["unreadable", u.id ?? "line " + u.line, "-", "-", "kept as is", "-", `line ${u.line}: ${u.reason}`])];
  const w = head.map((h, i) => Math.max(h.length, ...cells.map(c => String(c[i]).length)));
  return [head, ...cells].map(c => c.map((x, i) => String(x).padEnd(w[i])).join("  ").trimEnd()).join("\n");
}

export function formatShow(e, now = new Date()) {
  const r = row(e, now);
  const lines = [`${e.id}  (${e.kind})`, `status       ${e.status}${r.waiting_on ? ", waiting on " + r.waiting_on : ", done"}`];
  for (const [k, v] of Object.entries({ metric: r.metric, tool: r.tool, severity: e.severity, pr: e.pr && "#" + e.pr,
    merge_commit: e.merge_commit, release: e.release && `${e.release} (${e.release_at})`, base_commit: e.base_commit, brief: e.brief,
    first_seen: e.first_seen, last_seen: e.last_seen })) if (v) lines.push(k.padEnd(13) + v);
  lines.push("", "history");
  for (const h of e.history) lines.push(`  ${h.at}  ${h.status.padEnd(17)} ${h.ref}${h.by ? "  (" + h.by + ")" : ""}${h.note ? "  " + h.note : ""}`);
  if (e.fix_runs?.length) {
    lines.push("", "fix runs");
    for (const f of e.fix_runs) lines.push(`  ${f.at}  ${f.verdict} at ${f.step ?? "-"}${f.pr ? "  pr#" + f.pr : ""}${f.reason ? "  " + f.reason : ""}`);
  }
  return lines.join("\n");
}

// ---- Targets ----

async function loadTargets() {
  try {
    const mod = await import("./targets.mjs");
    return Object.fromEntries((mod.TARGETS ?? []).filter(t => LABEL.test(t?.id || "")).map(t =>
      [t.id, clean({ check: t.check, metric: t.metric, tool: t.tool ?? undefined, better: t.better, threshold: t.threshold })]));
  } catch { return {}; }
}

export function trackTarget({ ledger, id, target, base, now = new Date() }) {
  if (!LABEL.test(id || "")) throw Error("Expected a target id label");
  const t = clean({ check: target?.check, metric: target?.metric, tool: target?.tool ?? undefined, better: target?.better });
  return updateLedger(ledger, entries => {
    if (entries.has(id)) throw Error(id + " is already in the ledger");
    const e = newEntry({ id, kind: "target", now, by: "manual", ref: "target:" + id, target: t, metric: t.metric,
      ...(base && { base_commit: base }) });
    validateEntry(e);
    entries.set(id, e);
    return e;
  });
}

// ---- CLI ----

const USAGE = `usage: npm run loop:ledger -- list [--status s] [--kind finding|target] [--json]
       npm run loop:ledger -- show <id> [--json]
       npm run loop:ledger -- sync [--json] [--no-fetch] [--scores-dir dist/scores]
       npm run loop:ledger -- set <id> <status> [--ref <ref>] [--pr <n>] [--note "<text>"]
       npm run loop:ledger -- track <target-id> [--check c --metric m [--tool t] [--better higher|lower]] [--base <sha>]`;

export function parseArgs(argv) {
  const o = { json: false, fetch: true }, pos = [];
  const value = (a, i) => { if (argv[i + 1] == null) throw Error(a + " needs a value"); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--no-fetch") o.fetch = false;
    else if (["--status", "--kind", "--ref", "--pr", "--note", "--check", "--metric", "--tool", "--better", "--base", "--scores-dir"].includes(a))
      o[a.slice(2).replace("-", "_")] = value(a, i++);
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else pos.push(a);
  }
  return { cmd: pos[0], args: pos.slice(1), ...o };
}

export async function main(argv, { log = console.log, error = console.error, env = process.env, facts, now = new Date() } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { error(e.message + "\n" + USAGE); return 2; }
  const ledger = ledgerPath(env);
  try {
    if (o.cmd === "list") {
      if (o.status && !STATUSES.includes(o.status)) throw Error("--status must be one of " + STATUSES.join(", "));
      const rows = listEntries(ledger, { status: o.status, kind: o.kind, now });
      // Unreadable lines are listed whatever the filter: they are kept, never dropped, and need a look.
      const unreadable = unreadableLines(ledger);
      log(o.json ? JSON.stringify({ v: LEDGER_VERSION, ledger, at: now.toISOString(), entries: rows, unreadable }, null, 2)
        : formatList(rows, unreadable));
      return 0;
    }
    if (o.cmd === "show") {
      const e = readLedger(ledger).get(o.args[0]);
      if (!e) throw noEntry(ledger, o.args[0]);
      log(o.json ? JSON.stringify({ ...e, waiting_on: waitingOn(e) }, null, 2) : formatShow(e, now));
      return 0;
    }
    if (o.cmd === "set") {
      const [id, status] = o.args;
      const pr = o.pr != null ? Number(o.pr) : undefined;
      if (pr != null && !(Number.isInteger(pr) && pr > 0)) throw Error("--pr must be a pull request number");
      const ref = o.ref ?? (pr ? "pr#" + pr : null);
      const e = transition(ledger, id, status, ref, { now, by: "manual", note: o.note, patch: clean({ pr }) });
      log(o.json ? JSON.stringify(e) : `${e.id}: ${e.status}`);
      return 0;
    }
    if (o.cmd === "track") {
      const known = (await loadTargets())[o.args[0]];
      const target = known ?? { check: o.check, metric: o.metric, tool: o.tool, better: o.better };
      const e = trackTarget({ ledger, id: o.args[0], target, base: o.base, now });
      log(o.json ? JSON.stringify(e) : `${e.id}: ${e.status} (target ${e.target.check} ${e.target.metric})`);
      return 0;
    }
    if (o.cmd === "sync") {
      const r = await syncLedger({ ledger, now, targets: await loadTargets(),
        facts: facts ?? defaultFacts({ fetch: o.fetch, scoresDir: o.scores_dir ?? SCORES_DIR }) });
      if (o.json) log(JSON.stringify(r, null, 2));
      else {
        for (const m of r.moves) log(`${m.id}: ${m.from} -> ${m.to} (${m.ref})`);
        for (const n of r.notes) log("note  " + n);
        for (const x of r.errors) error("error " + x);
        if (!r.moves.length && !r.notes.length && !r.errors.length) log("Nothing to advance.");
      }
      return r.errors.length ? 2 : 0;
    }
    error(USAGE);
    return 2;
  } catch (e) {
    error("loop:ledger: " + e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
