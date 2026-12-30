#!/usr/bin/env node
// Durable score history. dist/ is wiped between runs, so scores worth comparing against later are
// copied into a local store outside Git: ~/.local/share/tooldrawer-loop/scores/<commit>.jsonl, or
// $TOOLDRAWER_LOOP_HOME/scores. The store is append-only: records are deduplicated, never deleted.
//
//   npm run score:history -- save [<commit> | --all]
//   npm run score:history -- baseline [--baseline <sha|tag>] [--json]
//   npm run score:history -- trend <check> <metric> [--tool x] [--host h] [--last N] [--json]
//   npm run score:history -- list [--json]
//   npm run score:history -- save-merge [<ref>] [--quiet]   after a merge into dev (dev:merge, the hook)
//   npm run score:history -- install-hook                  post-merge hook that runs save-merge on dev
//
// Every function takes its git runner and directories as options so tests need no real repo.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve } from "node:path";
import os from "node:os";
import { guardArgs, isMain } from "../args.mjs";
import { SCORES_DIR, validateScore } from "./contracts.mjs";

export const DEFAULT_HOME = join(os.homedir(), ".local", "share", "tooldrawer-loop");
export const RELEASE_TAGS = "live-*"; // scripts/release.mjs tags releases live-<yyyymmdd>-<sha7>
const SHA = /^[0-9a-f]{7,40}$/;
const UNKNOWN_COMMIT = /^0+$/; // gitState() falls back to 0000000 outside a repo

export const loopHome = (env = process.env) => env.TOOLDRAWER_LOOP_HOME || DEFAULT_HOME;
export const storeDir = (env = process.env) => join(loopHome(env), "scores");

export function gitRunner(cwd = process.cwd()) {
  return (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
}

// Stable JSON so the same record always serializes the same way, whatever its key order.
export function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return "{" + Object.keys(value).sort().filter(k => value[k] !== undefined)
      .map(k => JSON.stringify(k) + ":" + canonical(value[k])).join(",") + "}";
  return JSON.stringify(value);
}

const dedupe = records => {
  const seen = new Set();
  return records.filter(r => { const k = canonical(r); return seen.has(k) ? false : (seen.add(k), true); });
};

// Files in dir that hold scores for commit, matching short and full shas in either direction.
function commitFiles(dir, commit) {
  if (!existsSync(dir) || !SHA.test(commit || "")) return [];
  return readdirSync(dir).filter(f => f.endsWith(".jsonl")).filter(f => {
    const name = f.slice(0, -6);
    return SHA.test(name) && (name.startsWith(commit) || commit.startsWith(name));
  }).map(f => join(dir, f));
}

// Lookup may use a short SHA, but both writers always name a file after the exact commit in each record.
function readFile(file) {
  const commit = basename(file, ".jsonl");
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => {
    const record = validateScore(JSON.parse(line));
    if (record.commit !== commit) throw Error("Score commit does not match file " + commit + ".jsonl");
    return record;
  });
}

// Every score for a commit from dist/scores and the durable store, deduplicated. Invalid lines throw.
export function loadScores(commit, { dist = SCORES_DIR, store = storeDir() } = {}) {
  return dedupe([dist, store].flatMap(dir => commitFiles(dir, commit)).flatMap(readFile));
}

// Append records to the store, one file per commit, skipping records it already holds.
export function saveScores(records, { store = storeDir() } = {}) {
  const byCommit = new Map();
  let ignored = 0;
  for (const r of records) {
    validateScore(r);
    if (UNKNOWN_COMMIT.test(r.commit)) { ignored++; continue; }
    if (!byCommit.has(r.commit)) byCommit.set(r.commit, []);
    byCommit.get(r.commit).push(r);
  }
  const result = { added: 0, kept: 0, ignored, files: [] };
  if (!byCommit.size) return result;
  mkdirSync(store, { recursive: true });
  for (const [commit, list] of byCommit) {
    const file = join(store, commit + ".jsonl");
    const have = new Set(existsSync(file) ? readFile(file).map(canonical) : []);
    const fresh = [];
    for (const r of list) {
      const k = canonical(r);
      if (have.has(k)) { result.kept++; continue; }
      have.add(k);
      fresh.push(r);
    }
    if (fresh.length) {
      appendFileSync(file, fresh.map(r => JSON.stringify(r)).join("\n") + "\n");
      result.added += fresh.length;
      result.files.push(file);
    }
  }
  return result;
}

// Copy one commit's dist scores, or every commit's with commit = null, into the store.
export function saveFromDist(commit, { dist = SCORES_DIR, store = storeDir() } = {}) {
  const files = commit ? commitFiles(dist, commit)
    : existsSync(dist) ? readdirSync(dist).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f)).map(f => join(dist, f)) : [];
  const records = files.flatMap(readFile);
  return { found: records.length, ...saveScores(records, { store }) };
}

// Tree ids for commits (full or short), via one `git cat-file --batch-check`. Unknown commits are left out.
export function treesOf(commits, { cwd = process.cwd() } = {}) {
  const out = new Map();
  if (!commits.length) return out;
  const text = execFileSync("git", ["cat-file", "--batch-check=%(objectname) %(objecttype)"], { cwd, encoding: "utf8",
    input: commits.map(c => c + "^{tree}").join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"] });
  text.split("\n").filter(Boolean).forEach((line, i) => { const [id, type] = line.split(" "); if (type === "tree") out.set(commits[i], id); });
  return out;
}

const storedNames = dir => existsSync(dir) ? readdirSync(dir).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f)).map(f => f.slice(0, -6)) : [];

// After a merge into dev: save the merged commit's scores to the store. When none were measured
// at that commit, reuse the clean records of a stored commit with the identical tree (a rebased
// branch head merged by fast-forward, squash or merge commit), with the commit field set to the
// merge. Returns ok false when neither exists: run `npm run check` at the merge.
export function saveMerged(commit, { trees = treesOf, dist = SCORES_DIR, store = storeDir() } = {}) {
  const own = saveFromDist(commit, { dist, store });
  const clean = loadScores(commit, { dist, store }).filter(r => !r.dirty);
  if (clean.length) return { commit, ok: true, source: "measured", records: clean.length, added: own.added, from: [] };
  const tree = trees([commit]).get(commit);
  if (!tree) return { commit, ok: false, source: null, records: 0, added: 0, from: [] };
  const names = [...new Set([...storedNames(dist), ...storedNames(store)])].filter(c => !c.startsWith(commit) && !commit.startsWith(c));
  const map = trees(names);
  const from = names.filter(c => map.get(c) === tree);
  // loadScores also finds longer names with the same prefix. Only use donors whose own tree matched.
  const records = from.flatMap(c => loadScores(c, { dist, store }).filter(r => r.commit === c && !r.dirty))
    .map(r => ({ ...r, commit }));
  if (!records.length) return { commit, ok: false, source: null, records: 0, added: 0, from };
  const saved = saveScores(records, { store });
  return { commit, ok: true, source: "same-tree", records: records.length, added: saved.added, from };
}

export const HOOK = `#!/bin/sh
# Installed by npm run score:history -- install-hook (docs/agent-loop.md). After a merge or pull into
# dev, save the merged commit's scores to the durable store. Never fails the merge.
[ "$(git branch --show-current)" = "dev" ] || exit 0
[ -f scripts/loop/history.mjs ] || exit 0
node scripts/loop/history.mjs save-merge HEAD --quiet || true
`;

// Write the post-merge hook. Refuses to replace a different hook already there.
export function installHook({ git = gitRunner() } = {}) {
  const file = resolve(git("rev-parse", "--git-path", "hooks/post-merge"));
  if (existsSync(file) && readFileSync(file, "utf8") !== HOOK) throw Error(`${file} already holds another hook. Add this line to it instead:\nnode scripts/loop/history.mjs save-merge HEAD --quiet || true`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, HOOK);
  chmodSync(file, 0o755);
  return file;
}

// The commit to compare against: --baseline when given, else the newest release tag reachable from
// HEAD that is not HEAD itself, else the merge base with origin/main. Never fetches.
export function resolveBaseline({ git = gitRunner(), override } = {}) {
  const head = git("rev-parse", "HEAD");
  if (override) {
    let commit;
    try { commit = git("rev-parse", "--verify", "--quiet", override + "^{commit}"); } catch { commit = ""; }
    if (!commit) throw Error(`Unknown baseline ${override}: not a commit or tag in this checkout.`);
    return { commit, ref: override, source: "override", head };
  }
  let tags = [];
  try { tags = git("tag", "--list", RELEASE_TAGS, "--merged", "HEAD", "--sort=-creatordate").split("\n").filter(Boolean); } catch {}
  for (const tag of tags) {
    const commit = git("rev-list", "-n", "1", tag);
    if (commit && commit !== head) return { commit, ref: tag, source: "release-tag", head };
  }
  let commit = "";
  try { commit = git("merge-base", "HEAD", "origin/main"); } catch {}
  if (!commit) throw Error("No baseline: no release tag reachable from HEAD and no merge base with origin/main. Pass --baseline <sha|tag>.");
  return { commit, ref: "origin/main", source: "merge-base", head };
}

// Baseline plus what is stored for it. ok is false when nothing is stored: callers must not pass.
export function checkBaseline({ git = gitRunner(), override, dist = SCORES_DIR, store = storeDir() } = {}) {
  const base = resolveBaseline({ git, override });
  const records = loadScores(base.commit, { dist, store });
  const dirty = records.filter(r => r.dirty).length;
  return { ...base, store, records: records.length, clean: records.length - dirty, dirty,
    checks: [...new Set(records.map(r => r.check))].sort(), ok: records.length > 0 };
}

// One key's values across the newest `last` commits on HEAD that have a score for it. Rows are
// newest first; each row is the latest run per tool and host at that commit, with the change from
// the next older row of the same tool and host.
export function trend({ check, metric, tool, host, last = 10, scan = 500, git = gitRunner(), dist = SCORES_DIR, store = storeDir() }) {
  if (!check || !metric) throw Error("trend needs <check> <metric>.");
  const commits = git("rev-list", "--max-count=" + scan, "HEAD").split("\n").filter(Boolean);
  const rows = [];
  let found = 0;
  for (const commit of commits) {
    if (found >= last) break;
    const matching = loadScores(commit, { dist, store }).filter(r => r.check === check && r.metric === metric
      && (tool == null || r.tool === tool) && (host == null || (r.env.host ?? r.env.os) === host));
    if (!matching.length) continue;
    found++;
    const groups = new Map();
    for (const r of matching) {
      const k = (r.tool ?? "-") + "|" + (r.env.host ?? r.env.os);
      groups.set(k, [...(groups.get(k) || []), r]);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const r = list[0];
      rows.push({ commit, tool: r.tool, host: r.env.host ?? r.env.os, value: r.value, unit: r.unit, better: r.better,
        verdict: r.verdict, n: r.n ?? null, runs: list.length, dirty: list.some(x => x.dirty), at: r.at, change: null });
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const older = rows.slice(i + 1).find(o => o.tool === rows[i].tool && o.host === rows[i].host);
    if (older && rows[i].value != null && older.value != null) rows[i].change = rows[i].value - older.value;
  }
  return { check, metric, tool: tool ?? null, host: host ?? null, commits: found, rows };
}

const num = v => v == null ? "-" : Number.isInteger(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(1) : String(Number(v.toPrecision(4)));

export function formatTrend(t) {
  const title = `${t.check} ${t.metric}${t.tool ? " tool=" + t.tool : ""}${t.host ? " host=" + t.host : ""}`;
  if (!t.rows.length) return title + "\nNo stored scores for this key on this branch.";
  const head = ["commit", "tool", "host", "value", "change", "verdict", "n", "runs"];
  const body = t.rows.map(r => [r.commit.slice(0, 7) + (r.dirty ? "*" : ""), r.tool ?? "-", r.host, num(r.value) + (r.value == null ? "" : " " + r.unit),
    r.change == null ? "" : (r.change > 0 ? "+" : "") + num(r.change), r.verdict, num(r.n), String(r.runs)]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(row => row[i].length)));
  const line = row => row.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  const notes = t.rows.some(r => r.dirty) ? "\n* scored with uncommitted changes" : "";
  return [title + ` (newest first, ${t.commits} commit${t.commits === 1 ? "" : "s"})`, line(head), ...body.map(line)].join("\n") + notes;
}

export function storedCommits({ store = storeDir() } = {}) {
  if (!existsSync(store)) return [];
  return readdirSync(store).filter(f => /^[0-9a-f]{7,40}\.jsonl$/.test(f))
    .map(f => ({ commit: f.slice(0, -6), records: readFile(join(store, f)).length }));
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json" || a === "--all" || a === "--quiet") args[a.slice(2)] = true;
    else if (["--baseline", "--tool", "--host", "--last", "--dist"].includes(a)) {
      if (argv[i + 1] == null) throw Error(a + " needs a value.");
      args[a.slice(2)] = argv[++i];
    } else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else args._.push(a);
  }
  return args;
}

const USAGE = `Usage: npm run score:history -- <command>
  save [<commit> | --all]         copy dist/scores into the durable store (default: HEAD)
  baseline [--baseline <sha|tag>] show the baseline commit and its stored scores; exits 1 when none
  trend <check> <metric> [--tool x] [--host h] [--last N]
  list                            stored commits
  save-merge [<ref>] [--quiet]    save a merged commit's scores (default HEAD); reuses a same-tree commit's
  install-hook                    add a post-merge hook that runs save-merge on dev
Add --json for machine output. Store: $TOOLDRAWER_LOOP_HOME/scores, default ~/.local/share/tooldrawer-loop/scores.`;

export function main(argv = process.argv.slice(2), { git = gitRunner(), env = process.env, out = console.log, err = console.error, trees } = {}) {
  let args;
  try { args = parseArgs(argv); } catch (e) { err(e.message + "\n" + USAGE); return 2; }
  const [cmd, ...rest] = args._;
  const store = storeDir(env);
  const dist = args.dist || SCORES_DIR;
  const print = (data, text) => out(args.json ? JSON.stringify(data, null, 2) : text);
  try {
    if (cmd === "save") {
      const commit = args.all ? null : rest[0] || git("rev-parse", "HEAD");
      const r = saveFromDist(commit, { dist, store });
      print({ commit, store, ...r }, r.found
        ? `Saved ${r.added} new score${r.added === 1 ? "" : "s"} to ${store} (${r.kept} already stored${r.ignored ? `, ${r.ignored} without a commit skipped` : ""}).`
        : `No scores in ${dist} for ${commit ?? "any commit"}. Nothing saved.`);
      return r.found ? 0 : 1;
    }
    if (cmd === "baseline") {
      const b = checkBaseline({ git, override: args.baseline, dist, store });
      print(b, b.ok
        ? `Baseline ${b.commit.slice(0, 7)} (${b.source}: ${b.ref}): ${b.records} stored scores across ${b.checks.join(", ")}${b.dirty ? `; ${b.dirty} from a dirty tree` : ""}.`
        : `Baseline ${b.commit.slice(0, 7)} (${b.source}: ${b.ref}) has no stored scores in ${store} or ${dist}. ` +
          `Check out that commit, run the gates, then npm run score:history -- save. Not a pass.`);
      return b.ok ? 0 : 1;
    }
    if (cmd === "trend") {
      const last = args.last == null ? 10 : Number(args.last);
      if (!Number.isInteger(last) || last < 1) throw Error("--last needs a positive whole number.");
      const t = trend({ check: rest[0], metric: rest[1], tool: args.tool, host: args.host, last, git, dist, store });
      print(t, formatTrend(t));
      return 0;
    }
    if (cmd === "save-merge") {
      const commit = git("rev-parse", "--verify", "--quiet", (rest[0] || "HEAD") + "^{commit}");
      if (!commit) throw Error(`Unknown commit ${rest[0]}.`);
      const r = saveMerged(commit, { dist, store, ...(trees && { trees }) });
      const text = r.ok
        ? `Saved scores for ${commit.slice(0, 7)} (${r.source === "measured" ? "measured there" : "same tree as " + r.from.map(c => c.slice(0, 7)).join(", ")}): ${r.added} new, ${r.records} total.`
        : `No scores for ${commit.slice(0, 7)} or any stored commit with the same tree. Run npm run check at it (in a heavy-job slot); it saves them.`;
      if (!args.quiet || !r.ok) print({ store, ...r }, text);
      return r.ok ? 0 : 1;
    }
    if (cmd === "install-hook") {
      const file = installHook({ git });
      print({ file }, `Installed ${file}. It runs on merges and pulls into dev in every worktree of this repository.`);
      return 0;
    }
    if (cmd === "list") {
      const list = storedCommits({ store });
      print({ store, commits: list }, list.length ? list.map(c => `${c.commit}  ${c.records}`).join("\n") : `No stored scores in ${store}.`);
      return 0;
    }
    err(USAGE);
    return 2;
  } catch (e) {
    err(e.message);
    return 2;
  }
}

if (isMain(import.meta)) {
  guardArgs("score:history", USAGE);
  process.exitCode = main();
}
