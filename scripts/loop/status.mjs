#!/usr/bin/env node
// Loop status: one page that says, in under a minute, what waits on the owner, what is in flight,
// which findings are open, what the fixer kept or reverted, and whether the loop itself is healthy.
//
//   npm run loop:status                       # short text summary
//   npm run loop:status -- --json             # the whole model as JSON
//   npm run loop:status -- --html [file]      # one self-contained HTML file (default <loop home>/status.html)
//   options: --home <dir> (default $TOOLDRAWER_LOOP_HOME or ~/.local/share/tooldrawer-loop), --no-gh
//
// It reads only: the ledger (through scripts/loop/ledger.mjs's migration), fix-runs/<run>/state.json and
// summary.json (loop:fix), fix-runs/auto-*/summary.json (loop:auto), the score store, the
// slot and run locks, runs.jsonl, schedule.json, `git worktree list` and, read-only,
// `gh pr list --label needs-owner-approval`. It writes nothing but the HTML file. Everything it shows
// is a label, a sha, a count, a time or a pull request link: never event rows or user content.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";
import { LEGACY, STATUSES, migrate, scanLedger, waitingOn } from "./ledger.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const APPROVAL_LABEL = "needs-owner-approval";
export const SLOTS = [1, 2, 3];
export const STALE_MIN = 30; // a lock whose owner is gone this long is stale (RULES.md)
export const ACTIVE_MIN = 120; // a run with no summary and activity within this many minutes is running
const MIN = 60000;

// The shared lifecycle (scripts/loop/ledger.mjs), plus the statuses older ledgers wrote. Unknown
// statuses are shown as they are, never dropped.
export const LIFECYCLE = [...STATUSES, ...Object.keys(LEGACY)];
export const CLOSED = new Set(["verified_in_field", "verified", "wont_fix"]);
const SEV_RANK = { high: 0, medium: 1, low: 2 };

// ---- Safe values: the page only ever prints these ----

const LABEL = /^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{0,99}$/;
export const label = v => typeof v === "string" && LABEL.test(v) ? v : null;
// Generated, fixed-vocabulary text (fix.mjs reasons, PR titles, thread names): keep plain characters.
export const plain = (v, max = 120) => typeof v === "string" && v.trim()
  ? v.replace(/[^A-Za-z0-9 _.:;,%()/#=+@-]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) || null : null;
const sha = v => typeof v === "string" && /^[0-9a-f]{7,40}$/.test(v) ? v : null;
const time = v => typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
const finite = v => typeof v === "number" && Number.isFinite(v) ? v : null;
const prUrl = v => typeof v === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(v) ? v : null;
const counts = c => c && typeof c === "object"
  ? Object.fromEntries(Object.entries(c).filter(([k, n]) => label(k) && finite(n) !== null)) : null;
const cohortOf = c => c && typeof c === "object" && !Array.isArray(c)
  ? Object.fromEntries(Object.entries(c).filter(([k, v]) => label(k) && label(String(v ?? ""))).map(([k, v]) => [k, String(v)])) : {};

function readJson(file) { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; } }
function mtime(file) { try { return statSync(file).mtime.toISOString(); } catch { return null; } }
function list(dir) { try { return readdirSync(dir); } catch { return []; } }

// ---- Ledger ----

// Last record per id wins for the entry; every fix run on any line is kept (older ledgers were
// append-only, each loop:fix line carrying only its own run). A line ledger.mjs can migrate is read in
// today's shape (kind, history, fix_runs, merge_commit); any other line is kept as it is.
export function readLedger(file) {
  const entries = new Map(), runs = new Map();
  let bad = 0;
  if (!existsSync(file)) return { entries, runs, bad, unreadable: [], present: false };
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { bad++; continue; }
    const id = label(r?.id);
    if (!id) { bad++; continue; }
    entries.set(id, migrate(r) ?? r);
    for (const run of [r.fix_run, ...(Array.isArray(r.fix_runs) ? r.fix_runs : [])]) {
      if (!run || typeof run !== "object") continue;
      const key = label(run.run) || `${id}@${run.at}`;
      runs.set(key, { ...runs.get(key), ...run, id });
    }
  }
  // Lines ledger.mjs keeps but cannot read (not JSON, or a shape no migration knows), with the reason.
  const unreadable = scanLedger(file).unreadable.map(({ line, id, reason }) => ({ line, id: label(id), reason: plain(reason) || "invalid" }));
  return { entries, runs, bad, unreadable, present: true };
}

function entryView(id, e, now) {
  const status = label(e.status) || "unknown";
  const kind = e.kind === "target" || e.kind === "finding" ? e.kind : e.target || e.check || e.source === "score" ? "target" : "finding";
  const lastFix = Array.isArray(e.fix_runs) && e.fix_runs.length ? e.fix_runs.at(-1) : e.fix_run;
  const cohort = cohortOf(e.cohort);
  const history = (Array.isArray(e.history) ? e.history : []).map(h => ({ status: label(h?.status) || "unknown", at: time(h?.at),
    ref: label(String(h?.ref ?? "")) })).filter(h => h.at);
  const pr = finite(e.pr) ?? finite(e.fix_pr) ?? finite(e.pr_number) ?? finite(e.fix_run?.pr) ?? null;
  const first = time(e.first_seen) ?? history[0]?.at ?? null;
  return {
    id, kind, status, known_status: LIFECYCLE.includes(status), waiting_on: LIFECYCLE.includes(status) ? waitingOn({ status, kind }) : null,
    severity: label(e.severity), metric: label(e.metric) || label(e.target?.metric),
    source: label(e.source) || (kind === "target" ? "score" : "field"), target_id: label(e.target_id),
    tool: label(e.tool) || cohort.tool || label(e.target?.tool) || null,
    check: label(e.check) || label(e.target?.check), cohort, first_seen: first, last_seen: time(e.last_seen),
    age_days: first ? Math.max(0, Math.floor((now - Date.parse(first)) / 86400000)) : null,
    updated: history.at(-1)?.at ?? time(e.marked) ?? time(e.last_seen) ?? time(e.fix_run?.at),
    pr, fix_commit: sha(e.merge_commit) || sha(e.fix_commit) || sha(e.merge_sha), base_commit: sha(e.base_commit), release: label(e.release),
    fix_runs: Array.isArray(e.fix_runs) ? e.fix_runs.length : e.fix_run ? 1 : 0,
    last_fix: lastFix && typeof lastFix === "object" ? { verdict: label(lastFix.verdict), step: label(lastFix.step), at: time(lastFix.at) } : null,
  };
}

// ---- Fix runs: fix-runs/<run>/summary.json from loop:fix, fix-runs/auto-<run>/summary.json from loop:auto ----

function moved(rows, metric) {
  const ok = (Array.isArray(rows) ? rows : []).filter(r => r && label(r.metric) && label(r.check));
  const pick = r => ({ status: label(r.status) || "unknown", check: r.check, tool: label(r.tool ?? ""), metric: r.metric,
    base: finite(r.base), head: finite(r.head), delta: finite(r.delta) });
  const own = metric ? ok.filter(r => r.metric === metric || `${r.check}.${r.metric}` === metric) : [];
  const order = { regressed: 0, missing: 1, improved: 2, changed: 3, new: 4 };
  const rest = ok.filter(r => r.status !== "unchanged" && !own.includes(r))
    .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || Math.abs(b.delta ?? 0) - Math.abs(a.delta ?? 0));
  return [...own, ...rest].slice(0, 3).map(pick);
}

export function runView(s, { dir, ledgerRun, entry, auto } = {}) {
  const gates = s?.gates && typeof s.gates === "object" ? s.gates : {};
  const pr = s?.pr && typeof s.pr === "object" ? s.pr : null;
  const run = label(s?.run) || label(ledgerRun?.run) || label(dir);
  return {
    run, id: label(s?.id) || label(ledgerRun?.id), verdict: label(s?.verdict) || label(ledgerRun?.verdict) || "unknown",
    step: label(s?.step) || label(ledgerRun?.step), reason: plain(s?.reason ?? ledgerRun?.reason),
    at: time(s?.finished) ?? time(s?.at) ?? time(ledgerRun?.at) ?? time(s?.started) ?? null,
    base: sha(s?.base) || sha(ledgerRun?.base), head: sha(s?.head) || sha(ledgerRun?.head), branch: label(s?.branch) || label(ledgerRun?.branch),
    pr: finite(pr?.number) ?? finite(s?.pr) ?? finite(ledgerRun?.pr), pr_url: prUrl(pr?.url) ?? prUrl(s?.pr_url),
    counts: counts(s?.compare?.counts) || counts(s?.counts) || counts(ledgerRun?.counts), moved: moved(s?.compare?.rows, entry?.metric),
    cost_usd: finite(gates.agent?.cost_usd) ?? finite(s?.cost_usd), turns: finite(gates.agent?.turns),
    tool: entry?.tool ?? null, metric: entry?.metric ?? null, auto: auto ?? (typeof dir === "string" && dir.startsWith("auto-")),
  };
}

// A loop:auto summary's per-pick results (scripts/loop/auto.mjs: results, else the picks).
const autoItems = s => [s?.results, s?.picks].find(a => Array.isArray(a) && a.length) || [];

// A run's owner process still runs: another host's pid cannot be checked, so it counts as live.
function liveOwner(s, { alive, host }) {
  const h = label(s?.host);
  if (h && h !== host && h !== host.split(".")[0]) return true;
  return !!finite(s?.pid) && alive(s.pid);
}

export function readFixRuns(home, { now, ledgerRuns = new Map(), entries = new Map(), alive = pidAlive, host = os.hostname() } = {}) {
  const base = join(home, "fix-runs");
  const done = [], active = [], stalled = [], autos = [];
  for (const dir of list(base).sort()) {
    const path = join(base, dir);
    if (!statSync(path).isDirectory()) continue;
    const summary = readJson(join(path, "summary.json"));
    const last = list(path).map(f => mtime(join(path, f))).filter(Boolean).sort().at(-1) || mtime(path);
    const idle = last ? (now - Date.parse(last)) / MIN : Infinity;
    if (dir.startsWith("auto-")) {
      // loop:auto writes summary.json from its start: status running, then done, interrupted or broken.
      const status = label(summary?.status) || (summary ? "done" : null);
      const owned = status === "running" && liveOwner(summary, { alive, host });
      const items = (status === "running" ? [] : autoItems(summary)).filter(i => i?.verdict)
        .map(i => runView(i, { dir: i?.run, entry: entries.get(i?.id), auto: true }));
      autos.push({ run: label(dir), status, at: time(summary?.finished) ?? time(summary?.started) ?? (summary ? last : null), started: time(summary?.started),
        done: !!summary && status !== "running", running: summary ? owned : idle < ACTIVE_MIN,
        picks: Array.isArray(summary?.picks) ? summary.picks.length : items.length, reason: plain(summary?.reason, 60),
        verdicts: items.reduce((t, i) => ({ ...t, [i.verdict]: (t[i.verdict] || 0) + 1 }), {}), items, last_activity: last });
      if (status === "running" && !owned) stalled.push({ run: label(dir), id: null, last_activity: last, idle_min: Number.isFinite(idle) ? Math.round(idle) : null, gone: true });
      continue;
    }
    // loop:fix writes state.json before it creates anything (scripts/loop/runs.mjs) and summary.json at its verdict.
    const state = readJson(join(path, "state.json"));
    if (summary) {
      const lr = ledgerRuns.get(summary.run);
      done.push(runView(summary, { dir, ledgerRun: lr, entry: entries.get(label(summary.id) || lr?.id), auto: !!state?.auto_run }));
    } else if (state && ["interrupted", "reaped"].includes(state.status)) {
      const lr = ledgerRuns.get(state.run);
      done.push(runView({ run: state.run, id: state.id, verdict: "interrupted", step: state.step, reason: state.reason, base: state.base,
        branch: state.branch, at: state.interrupted_at ?? last }, { dir, ledgerRun: lr, entry: entries.get(label(state.id)), auto: !!state.auto_run }));
    } else if (state?.status === "running") {
      const item = { run: label(state.run) || label(dir), id: label(state.id), step: label(state.step), last_activity: last,
        idle_min: Number.isFinite(idle) ? Math.round(idle) : null };
      if (liveOwner(state, { alive, host })) active.push(item); else stalled.push({ ...item, gone: true });
    } else {
      const id = [...entries.keys()].filter(k => dir.startsWith(k.replace(/[^a-z0-9_-]+/g, "-"))).sort((a, b) => b.length - a.length)[0] ?? null;
      const item = { run: label(dir), id, last_activity: last, idle_min: Number.isFinite(idle) ? Math.round(idle) : null };
      (idle < ACTIVE_MIN ? active : stalled).push(item);
    }
  }
  // Ledger fix runs without a summary file (an older loop home, or a deleted run folder) still count.
  const seen = new Set(done.map(r => r.run));
  for (const [key, lr] of ledgerRuns) if (!seen.has(key) && !seen.has(lr.run)) done.push(runView(null, { ledgerRun: lr, entry: entries.get(lr.id) }));
  done.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  autos.sort((a, b) => String(b.at ?? b.last_activity).localeCompare(String(a.at ?? a.last_activity)));
  return { done, active, stalled, autos };
}

// ---- Locks, worktrees, score store, runs log ----

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

export function parseOwner(text) {
  const j = (() => { try { return JSON.parse(text); } catch { return null; } })();
  if (j && typeof j === "object") return { name: plain(j.thread ?? j.owner ?? j.name, 60), pid: finite(Number(j.pid)) || null,
    host: label(j.host), started: time(j.started ?? j.start ?? j.at) };
  const t = String(text || "");
  // Free text such as "thread-name pid 123" or "thread-name 123" (a bare trailing number is the pid).
  const first = t.split("\n")[0];
  return { name: plain(first.replace(/\bpid\b.*$/i, "").replace(/\s\d{2,7}\s*$/, ""), 60),
    pid: Number(t.match(/\bpid[\s=:]+(\d+)/i)?.[1] ?? first.match(/\s(\d{2,7})\s*$/)?.[1]) || null,
    host: label(t.match(/\bhost[\s=:]+(\S+)/i)?.[1] ?? ""), started: time(t.match(/\b(?:start(?:ed)?|at)[\s=:]+(\S+)/i)?.[1] ?? "") };
}

export function readLocks(home, { now, alive = pidAlive, host = os.hostname() } = {}) {
  const dir = join(home, "locks");
  const lock = (path, name) => {
    if (!existsSync(path)) return { name, taken: false };
    const isDir = statSync(path).isDirectory();
    const files = isDir ? list(path) : [];
    const text = isDir ? files.map(f => { try { return readFileSync(join(path, f), "utf8"); } catch { return ""; } }).join("\n") : readFileSync(path, "utf8");
    const o = parseOwner(text);
    const since = o.started ?? mtime(path);
    const ageMin = since ? Math.round((now - Date.parse(since)) / MIN) : null;
    const sameHost = !o.host || o.host === host || o.host === host.split(".")[0];
    const gone = o.pid ? sameHost && !alive(o.pid) : !text.trim();
    return { name, taken: true, owner: o.name, pid: o.pid, since, age_min: ageMin,
      owner_gone: gone, stale: gone && ageMin !== null && ageMin > STALE_MIN };
  };
  const slots = SLOTS.map(n => lock(join(dir, "slot-" + n), "slot-" + n));
  const others = list(dir).filter(f => f !== ".gone" && !/^slot-\d+$/.test(f)).map(f => lock(join(dir, f), label(f) || "lock"));
  return { slots, others };
}

export function readWorktrees(home, { runs, git = defaultGit } = {}) {
  const dir = join(home, "worktrees");
  const byRun = new Map(runs.done.map(r => [r.run, r]));
  const activeRuns = new Set(runs.active.map(r => r.run));
  const kept = [], orphans = [];
  for (const name of list(dir)) {
    const run = name.replace(/-base$/, "");
    const r = byRun.get(run);
    const isBase = name.endsWith("-base");
    if (activeRuns.has(run)) continue;
    // Base worktrees are always removed at the end of a run; a kept fix needs none once its PR is open.
    if (r && !isBase && (r.verdict !== "keep" || !r.pr)) kept.push({ name: label(name), verdict: r.verdict });
    else orphans.push({ name: label(name), why: !r ? "no finished run" : isBase ? "base worktree left behind" : "kept fix whose pull request is open" });
  }
  // git's own view: worktrees under the loop home whose folder is gone.
  const prunable = [];
  const out = git(["worktree", "list", "--porcelain"]);
  if (out != null) {
    for (const block of out.split("\n\n")) {
      const path = block.match(/^worktree (.+)$/m)?.[1];
      if (path && path.startsWith(dir) && (/^prunable/m.test(block) || !existsSync(path))) prunable.push({ name: label(path.slice(dir.length + 1)) || "worktree" });
    }
  }
  return { kept, orphans, prunable, git_checked: out != null };
}

export function readScoreStore(home) {
  const dir = join(home, "scores");
  const files = list(dir).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f));
  let records = 0;
  for (const f of files) { try { records += readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).length; } catch { /* unreadable */ } }
  const newest = files.map(f => mtime(join(dir, f))).filter(Boolean).sort().at(-1) ?? null;
  return { commits: files.length, records, newest };
}

// runs.jsonl: one line per scheduled or manual loop run, {kind, at, code, ...counts}. loop:triage writes it.
export function appendRun(home, record) {
  mkdirSync(home, { recursive: true });
  appendFileSync(join(home, "runs.jsonl"), JSON.stringify({ v: 1, ...record }) + "\n");
}
export function readRuns(home) {
  const file = join(home, "runs.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(r => r && label(r.kind) && time(r.at))
    .map(r => ({ kind: r.kind, at: time(r.at), code: finite(r.code), findings: finite(r.findings), regressed: finite(r.regressed),
      briefs: finite(r.briefs), step: label(r.step) }));
}

// ---- GitHub, read-only ----

function defaultGit(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", timeout: 20000 });
  return r.status === 0 ? r.stdout : null;
}

export function defaultGh() {
  const r = spawnSync("gh", ["pr", "list", "--label", APPROVAL_LABEL, "--state", "open", "--limit", "50",
    "--json", "number,title,url,headRefName,baseRefName,createdAt,isDraft,statusCheckRollup"], { cwd: ROOT, encoding: "utf8", timeout: 30000 });
  if (r.error || r.status !== 0) return { ok: false, note: "gh pr list failed" + (r.error ? " (" + (r.error.code || "not found") + ")" : ` (exit ${r.status})`) };
  try { return { ok: true, prs: JSON.parse(r.stdout) }; } catch { return { ok: false, note: "gh printed no JSON" }; }
}

export function checksOf(rollup) {
  const list = Array.isArray(rollup) ? rollup : [];
  if (!list.length) return "none";
  const states = list.map(c => String(c?.conclusion || c?.state || c?.status || "").toUpperCase());
  if (states.some(s => ["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(s))) return "failing";
  if (states.some(s => ["", "PENDING", "QUEUED", "IN_PROGRESS", "EXPECTED", "WAITING", "REQUESTED"].includes(s))) return "running";
  return "passing";
}

function prView(p, now) {
  return { number: finite(p?.number), url: prUrl(p?.url), title: plain(p?.title, 100), branch: label(p?.headRefName),
    base: label(p?.baseRefName), draft: !!p?.isDraft, checks: checksOf(p?.statusCheckRollup),
    age_days: time(p?.createdAt) ? Math.floor((now - Date.parse(p.createdAt)) / 86400000) : null };
}

// ---- The model ----

export function collectStatus({ home, now = new Date(), gh = defaultGh, git = defaultGit, alive = pidAlive, host = os.hostname(),
  useGh = true, scheduleTasks = [] } = {}) {
  const t = now.getTime();
  const ledgerFile = join(home, "ledger.jsonl");
  const ledger = readLedger(ledgerFile);
  const entries = new Map([...ledger.entries].map(([id, e]) => [id, entryView(id, e, t)]));
  const runs = readFixRuns(home, { now: t, ledgerRuns: ledger.runs, entries, alive, host });
  const locks = readLocks(home, { now: t, alive, host });
  const worktrees = readWorktrees(home, { runs, git });
  const store = readScoreStore(home);
  const runLog = readRuns(home);
  const schedule = readJson(join(home, "schedule.json"));
  const ghResult = useGh ? gh() : { ok: false, note: "skipped (--no-gh)" };
  const prs = ghResult.ok ? (ghResult.prs || []).map(p => prView(p, t)).filter(p => p.number !== null) : [];
  const prNumbers = new Set(prs.map(p => p.number));
  const prOf = n => prs.find(p => p.number === n);
  const repoUrl = prs.find(p => p.url)?.url?.replace(/\/pull\/\d+$/, "") ?? null;

  // Waiting on you: PRs ready for a decision, releases that need an OK, and owner-gated packets.
  const waiting = [];
  for (const p of prs) {
    if (p.checks === "running" || p.draft) continue;
    const e = [...entries.values()].find(x => x.pr === p.number) ?? entries.get(p.branch?.replace(/^loop\/fix-/, "").replace(/-\d+$/, ""));
    waiting.push({ kind: "review", what: p.checks === "failing" ? "Checks failing: rerun or close" : "Review and merge, or close",
      pr: p.number, url: p.url, title: p.title, branch: p.branch, checks: p.checks, age_days: p.age_days, id: e?.id ?? null });
  }
  if (!ghResult.ok) {
    // Without gh, fall back to what the ledger and run summaries know about kept fixes.
    const seen = new Set();
    for (const r of runs.done) if (r.verdict === "keep" && r.pr && !seen.has(r.pr) && !CLOSED.has(entries.get(r.id)?.status) &&
      !["merged", "released", "fixed_pending_release"].includes(entries.get(r.id)?.status)) {
      seen.add(r.pr);
      waiting.push({ kind: "review", what: "Review and merge, or close (from the ledger; GitHub not checked)", pr: r.pr, url: r.pr_url, id: r.id, branch: r.branch });
    }
  }
  for (const e of entries.values()) if (e.status === "merged" || LEGACY[e.status] === "merged")
    waiting.push({ kind: "release", what: "Merged on dev; a release needs your OK", id: e.id, commit: e.fix_commit, since: e.updated });
  if (!schedule?.tasks?.length && scheduleTasks.length)
    waiting.push({ kind: "packet", what: `Approve the loop schedule: ${scheduleTasks.length} tasks prepared, none scheduled`,
      tasks: scheduleTasks.map(s => label(s.name)).filter(Boolean), doc: "docs/agent-loop.md#scheduling-it" });

  // In flight: work that moves without you right now.
  const inFlight = [
    ...runs.active.map(r => ({ kind: "fixer", what: "Fixer agent running", run: r.run, id: r.id, since: r.last_activity })),
    ...runs.autos.filter(a => a.running).map(a => ({ kind: "auto", what: "Hill-climb pass running", run: a.run, since: a.last_activity })),
    ...prs.filter(p => p.checks === "running" || p.draft).map(p => ({ kind: "pr", what: p.draft ? "Draft fix PR" : "Fix PR checks running",
      pr: p.number, url: p.url, title: p.title, branch: p.branch })),
    ...[...entries.values()].filter(e => e.status === "fix_pr_open" && e.pr && !prNumbers.has(e.pr) && ghResult.ok)
      .map(e => ({ kind: "pr", what: "Fix PR open (not labelled for review)", pr: e.pr, id: e.id })),
    ...[...entries.values()].filter(e => e.status === "released").map(e => ({ kind: "field", what: `Released${e.release ? " in " + e.release : ""}; waiting for a full field window`, id: e.id })),
  ];

  const open = [...entries.values()].filter(e => !CLOSED.has(e.status))
    .sort((a, b) => (SEV_RANK[a.severity] ?? 3) - (SEV_RANK[b.severity] ?? 3) || (b.age_days ?? 0) - (a.age_days ?? 0) || a.id.localeCompare(b.id));
  const closed = [...entries.values()].filter(e => CLOSED.has(e.status));
  const history = runs.done.map(r => ({ ...r, pr_url: r.pr_url ?? (r.pr && (prOf(r.pr)?.url ?? (repoUrl ? `${repoUrl}/pull/${r.pr}` : null))) }));

  // Health
  const lastTriage = runLog.filter(r => r.kind === "triage").at(-1)
    ?? (entries.size ? { kind: "triage", at: [...entries.values()].map(e => e.last_seen).filter(Boolean).sort().at(-1) ?? null, inferred: true } : null);
  const lastAuto = runs.autos[0] ?? null;
  const issues = [
    ...locks.slots.filter(s => s.stale).map(s => `${s.name} is stale: its owner has been gone ${s.age_min} min`),
    ...locks.others.filter(s => s.stale).map(s => `${s.name} is stale: its owner has been gone ${s.age_min} min`),
    ...worktrees.orphans.map(w => `Orphan worktree ${w.name}: ${w.why}`),
    ...worktrees.prunable.map(w => `Worktree ${w.name} is registered but its folder is gone (git worktree prune)`),
    ...runs.stalled.map(r => r.gone ? `Run ${r.run} stopped without a verdict: its process is gone (npm run loop:auto -- --reap cleans it)`
      : `Run ${r.run} has no summary and no activity for ${r.idle_min} min`),
    ...ledger.unreadable.map(u => `Unreadable ledger line ${u.line}${u.id ? " (" + u.id + ")" : ""}: ${u.reason}. Kept as it is, not deleted`),
    ...[...new Set(open.filter(e => !e.known_status).map(e => e.status))].map(s => `Unknown status "${s}" in the ledger`),
  ];
  const health = {
    last_triage: lastTriage, last_auto: lastAuto && { run: lastAuto.run, status: lastAuto.status, at: lastAuto.at ?? lastAuto.last_activity,
      done: lastAuto.done, running: lastAuto.running, picks: lastAuto.picks, verdicts: lastAuto.verdicts },
    slots: locks.slots, locks: locks.others, worktrees_kept: worktrees.kept, worktrees_checked: worktrees.git_checked,
    score_store: store, ledger: { present: ledger.present, entries: entries.size, closed: closed.length, unreadable: ledger.unreadable.length },
    schedule: schedule?.tasks?.length ? { tasks: schedule.tasks.map(label).filter(Boolean), at: time(schedule.at) } : null,
    github: ghResult.ok ? { ok: true, open_prs: prs.length } : { ok: false, note: plain(ghResult.note) || "gh unavailable" },
    issues,
  };
  return { v: 1, generated_at: now.toISOString(), home_label: home === defaultHome() ? "~/.local/share/tooldrawer-loop" : "custom loop home",
    waiting, in_flight: inFlight, open, closed: closed.length, history, health };
}

export const defaultHome = (env = process.env) => env.TOOLDRAWER_LOOP_HOME || join(os.homedir(), ".local", "share", "tooldrawer-loop");

// ---- Rendering ----

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export function ago(at, now) {
  if (!at) return "never";
  const m = Math.round((now - Date.parse(at)) / MIN);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  if (m < 48 * 60) return Math.round(m / 60) + " h ago";
  return Math.round(m / 1440) + " days ago";
}
const n = v => v === null || v === undefined ? "–" : Number.isInteger(v) ? String(v) : String(+Number(v).toPrecision(4));
const short = s => s ? s.slice(0, 7) : "–";
const countsText = c => c ? Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(" · ") || "no rows" : null;
const link = (url, text) => url ? `<a href="${esc(url)}">${esc(text)}</a>` : esc(text);
const prLink = (num, url) => num ? link(url, "#" + num) : "";
const chip = (text, kind = "") => `<span class="chip ${esc(kind)}">${esc(text)}</span>`;
const verdictKind = v => ({ keep: "good", revert: "bad", broken: "warn", interrupted: "warn" })[v] || "";

function section(id, title, count, body, empty) {
  return `<section id="${id}"><h2>${esc(title)}${count ? ` <span class="count">${count}</span>` : ""}</h2>${count ? body : `<p class="empty">${esc(empty)}</p>`}</section>`;
}
const item = (head, meta) => `<li><div class="head">${head}</div>${meta ? `<div class="meta">${meta}</div>` : ""}</li>`;

export function renderHtml(m) {
  const now = Date.parse(m.generated_at);
  const h = m.health;
  const summaryBits = [
    m.waiting.length ? `<strong>${m.waiting.length} waiting on you</strong>` : "<strong>Nothing waiting on you</strong>",
    `${m.in_flight.length} in flight`, `${m.open.length} open findings`,
    `last triage ${h.last_triage?.at ? ago(h.last_triage.at, now) : "never"}`,
    h.issues.length ? `<span class="warnText">${h.issues.length} health ${h.issues.length === 1 ? "issue" : "issues"}</span>` : "loop healthy",
  ];

  const waiting = m.waiting.map(w => w.kind === "review"
    ? item(`${chip("review", w.checks === "failing" ? "bad" : "good")} ${prLink(w.pr, w.url)} ${esc(w.title || w.branch || "")}`,
      [esc(w.what), w.checks && "checks " + esc(w.checks), w.id && "finding <code>" + esc(w.id) + "</code>", w.age_days != null && `opened ${w.age_days} d ago`].filter(Boolean).join(" · "))
    : w.kind === "release"
      ? item(`${chip("release", "warn")} <code>${esc(w.id)}</code>`, [esc(w.what), w.commit && "fix " + esc(short(w.commit)), w.since && ago(w.since, now)].filter(Boolean).join(" · "))
      : item(`${chip("packet", "warn")} ${esc(w.what)}`, [w.tasks?.length && "tasks: " + w.tasks.map(t => `<code>${esc(t)}</code>`).join(", "), w.doc && "see <code>" + esc(w.doc) + "</code>"].filter(Boolean).join(" · ")));

  const flight = m.in_flight.map(f => item(`${chip(f.kind)} ${f.pr ? prLink(f.pr, f.url) + " " : ""}${esc(f.what)}`,
    [f.id && "<code>" + esc(f.id) + "</code>", f.run && "run <code>" + esc(f.run) + "</code>", f.title && esc(f.title), f.since && "last activity " + ago(f.since, now)].filter(Boolean).join(" · ")));

  const open = m.open.map(e => item(`${chip(e.severity || "no severity", e.severity === "high" ? "bad" : e.severity === "medium" ? "warn" : "")} <code>${esc(e.id)}</code>`,
    [`status ${chip(e.status, e.known_status ? "" : "warn")}`, e.metric && "metric <code>" + esc(e.metric) + "</code>",
      Object.entries(e.cohort).length ? Object.entries(e.cohort).map(([k, v]) => `${esc(k)}=<code>${esc(v)}</code>`).join(" ") : e.source === "score" ? "score target" : null,
      e.age_days != null && `age ${e.age_days} d`, e.pr && "PR #" + e.pr].filter(Boolean).join(" · ")));

  const hist = m.history.slice(0, 25).map(r => item(
    `${chip(r.verdict.toUpperCase(), verdictKind(r.verdict))} ${esc(r.tool || "")} <code>${esc(r.metric || r.id || "")}</code> ${r.pr ? prLink(r.pr, r.pr_url) : ""}`,
    [r.at && ago(r.at, now), `${esc(short(r.base))} → ${esc(short(r.head))}`,
      r.reason ? esc(r.reason) : r.step && "at " + esc(r.step),
      ...r.moved.map(x => `${esc(x.check)}${x.tool ? "/" + esc(x.tool) : ""} ${esc(x.metric)}: ${n(x.base)} → ${n(x.head)} (${esc(x.status)})`),
      countsText(r.counts) && esc(countsText(r.counts)), r.cost_usd != null && "$" + r.cost_usd.toFixed(2) + (r.turns ? `, ${r.turns} turns` : ""),
      r.auto && "loop:auto"].filter(Boolean).join(" · ")));

  const slotText = h.slots.map(s => s.taken
    ? `${esc(s.name)}: ${s.stale ? chip("stale", "bad") + " " : ""}${esc(s.owner || "unnamed")}${s.age_min != null ? ", " + s.age_min + " min" : ""}`
    : `${esc(s.name)}: free`).join("<br>");
  const healthRows = [
    ["Last triage run", h.last_triage?.at ? `${ago(h.last_triage.at, now)}${h.last_triage.inferred ? " (from the ledger)" : h.last_triage.code != null ? ", exit " + h.last_triage.code : ""}${h.last_triage.briefs != null ? `, ${h.last_triage.briefs} new ${h.last_triage.briefs === 1 ? "brief" : "briefs"}` : ""}` : "never"],
    ["Last hill-climb run", h.last_auto ? `${ago(h.last_auto.at, now)}${h.last_auto.running ? " (running)" : ""}, ${h.last_auto.picks} picks${countsText(h.last_auto.verdicts) ? ": " + esc(countsText(h.last_auto.verdicts)) : ""}` : "never"],
    ["Schedule", h.schedule ? `${h.schedule.tasks.map(t => "<code>" + esc(t) + "</code>").join(", ")}` : "not scheduled"],
    ["Heavy-job slots", `${h.slots.filter(s => s.taken).length} of ${h.slots.length} taken<br>${slotText}`],
    ...(h.locks.length ? [["Other locks", h.locks.map(l => `${esc(l.name)}${l.stale ? " " + chip("stale", "bad") : ""}`).join(", ")]] : []),
    ["Worktrees kept for inspection", h.worktrees_kept.length ? h.worktrees_kept.map(w => `<code>${esc(w.name)}</code> (${esc(w.verdict)})`).join("<br>") : "none"],
    ["Score store", `${h.score_store.commits} commits, ${h.score_store.records} records${h.score_store.newest ? ", newest " + ago(h.score_store.newest, now) : ""}`],
    ["Ledger", h.ledger.present ? `${h.ledger.entries} entries, ${h.ledger.closed} closed` : "no ledger yet"],
    ["GitHub", h.github.ok ? `read ${h.github.open_prs} open PRs labelled <code>${APPROVAL_LABEL}</code>` : esc(h.github.note) + "; review items come from the ledger"],
  ];
  const healthHtml = (h.issues.length ? `<ul class="issues">${h.issues.map(i => `<li>${esc(i)}</li>`).join("")}</ul>` : `<p class="empty">No stale locks, orphan worktrees or stalled runs.</p>`)
    + `<dl>${healthRows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Loop status</title>
<style>
:root{--bg:#f7f6f3;--card:#fff;--ink:#1d1d1f;--muted:#5f6368;--line:#e3e1dc;--gold:#b7791f;--good:#1e7a46;--bad:#b42318;--warn:#a15c07;--chip:#efede8}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--card:#1e1e1e;--ink:#ececec;--muted:#a3a3a3;--line:#333;--gold:#e0a43a;--good:#4cc38a;--bad:#ff7b72;--warn:#e3a33b;--chip:#2a2a2a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:860px;margin:0 auto;padding:20px 16px 48px}
header h1{font-size:22px;margin:0 0 4px}
.sub{color:var(--muted);font-size:13px;margin:0 0 12px}
.summary{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--gold);border-radius:10px;padding:12px 14px;margin:0 0 20px}
.summary span{white-space:nowrap}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px;margin:0 0 14px}
h2{font-size:16px;margin:0 0 10px}
.count{display:inline-block;min-width:22px;padding:0 7px;border-radius:11px;background:var(--gold);color:#fff;font-size:13px;text-align:center}
ul{list-style:none;margin:0;padding:0}
li{padding:9px 0;border-top:1px solid var(--line);overflow-wrap:anywhere}
li:first-child{border-top:0;padding-top:0}
.head{font-weight:600}
.meta{color:var(--muted);font-size:13px;margin-top:2px}
.chip{display:inline-block;padding:0 7px;border-radius:6px;background:var(--chip);font-size:12px;font-weight:600;letter-spacing:.02em;vertical-align:1px}
.chip.good{color:var(--good)}.chip.bad{color:var(--bad)}.chip.warn{color:var(--warn)}
.warnText{color:var(--warn);font-weight:600}
code{font:12.5px ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
a{color:var(--gold)}
.empty{margin:0;color:var(--muted)}
.issues li{color:var(--bad);font-weight:600;border:0;padding:2px 0}
.issues{margin-bottom:10px}
dl{display:grid;grid-template-columns:minmax(120px,190px) 1fr;gap:6px 12px;margin:10px 0 0;font-size:14px}
dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
@media (max-width:520px){dl{grid-template-columns:1fr}dd{margin-bottom:6px}}
</style>
</head>
<body>
<main>
<header><h1>Loop status</h1><p class="sub">Generated ${esc(m.generated_at.replace("T", " ").slice(0, 16))} UTC from ${esc(m.home_label)}. Labels and numbers only.</p></header>
<p class="summary">${summaryBits.map(b => `<span>${b}</span>`).join(" · ")}</p>
${section("waiting", "Waiting on you", m.waiting.length, `<ul>${waiting.join("")}</ul>`, "Nothing waiting on you.")}
${section("in-flight", "In flight", m.in_flight.length, `<ul>${flight.join("")}</ul>`, "Nothing in flight: no fixer running and no fix PR with checks running.")}
${section("open", "Open findings", m.open.length, `<ul>${open.join("")}</ul>`, m.closed ? `No open findings. ${m.closed} closed.` : "No open findings.")}
${section("history", "History", m.history.length, `<ul>${hist.join("")}</ul>${m.history.length > 25 ? `<p class="empty">${m.history.length - 25} older runs not shown.</p>` : ""}`, "No fixer runs yet.")}
<section id="health"><h2>Loop health</h2>${healthHtml}</section>
</main>
</body>
</html>
`;
}

export function renderText(m) {
  const now = Date.parse(m.generated_at);
  const h = m.health;
  const lines = [`Loop status (${m.generated_at})`, "",
    m.waiting.length ? `Waiting on you (${m.waiting.length}):` : "Nothing waiting on you.",
    ...m.waiting.map(w => `  - ${w.pr ? "#" + w.pr + " " : ""}${w.what}${w.id ? " [" + w.id + "]" : ""}${w.url ? " " + w.url : ""}`),
    "", `In flight: ${m.in_flight.length}`, ...m.in_flight.map(f => `  - ${f.what}${f.pr ? " #" + f.pr : ""}${f.id ? " [" + f.id + "]" : ""}`),
    `Open findings: ${m.open.length}`, ...m.open.slice(0, 10).map(e => `  - ${e.severity ?? "-"} ${e.id} (${e.status}${e.age_days != null ? ", " + e.age_days + " d" : ""})`),
    `History: ${m.history.length} runs (${["keep", "revert", "broken", "interrupted"].map(v => m.history.filter(r => r.verdict === v).length + " " + v).join(", ")})`,
    ...m.history.slice(0, 5).map(r => `  - ${r.verdict.toUpperCase()} ${r.id ?? r.run} ${short(r.base)}→${short(r.head)}${r.reason ? ": " + r.reason : ""}${r.pr ? " #" + r.pr : ""}`),
    "", `Last triage: ${h.last_triage?.at ? ago(h.last_triage.at, now) : "never"}. Last hill-climb: ${h.last_auto ? ago(h.last_auto.at, now) : "never"}. Slots taken: ${h.slots.filter(s => s.taken).length}/${h.slots.length}.`,
    ...(h.issues.length ? ["Health issues:", ...h.issues.map(i => "  ! " + i)] : ["No health issues."]),
    ...(h.github.ok ? [] : ["GitHub: " + h.github.note])];
  return lines.join("\n");
}

// ---- CLI ----

export function parseArgs(argv, env = process.env) {
  const o = { json: false, html: null, home: defaultHome(env), gh: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--no-gh") o.gh = false;
    else if (a === "--home") { if (!argv[i + 1]) throw Error("--home needs a folder"); o.home = resolve(argv[++i]); }
    else if (a === "--html") o.html = argv[i + 1] && !argv[i + 1].startsWith("--") ? resolve(argv[++i]) : "";
    else throw Error("Unknown argument " + a);
  }
  if (o.html === "") o.html = join(o.home, "status.html");
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(e.message + "\nUsage: npm run loop:status -- [--json] [--html [file]] [--home <dir>] [--no-gh]");
    process.exit(2);
  }
  const { TASKS } = await import("./schedule-packet.mjs");
  const m = collectStatus({ home: o.home, useGh: o.gh, scheduleTasks: TASKS });
  if (o.html) {
    mkdirSync(dirname(o.html), { recursive: true });
    writeFileSync(o.html, renderHtml(m));
  }
  if (o.json) console.log(JSON.stringify(m, null, 2));
  else {
    console.log(renderText(m));
    if (o.html) console.log("\nPage: " + o.html);
  }
}
