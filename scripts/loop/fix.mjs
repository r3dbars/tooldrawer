#!/usr/bin/env node
// Fixer loop: hand one triage brief to a headless agent in its own worktree, gate what it did with
// the repro, the fast check and a score comparison, and open a pull request for the owner only when
// the comparison says keep. It never merges.
//
//   npm run loop:fix -- <finding-id> [--base origin/dev] [--brief file] [--repro "npm run ..."]
//     [--score "<command>"]... [--port 9116] [--model claude-opus-5-5] [--max-turns 60]
//     [--timeout-min 40] [--step-timeout-min 30] [--repeat 1] [--target <check>/<metric>] [--max-budget-usd 25]
//     [--agent-cmd <executable>] [--min-gain 0.002] [--guard <target-id>] [--no-pr] [--no-slot] [--json]
//
// --guard names a hill-climb target (scripts/loop/targets.mjs) whose held-out guards gate the fix; a
// score target's ledger entry names one by itself (target_id). Its guard paths are sealed from the
// agent (no Read, no Edit), its protected paths join the gate paths, and its guard commands run on
// both sides only after the agent stops. A fix is kept only when every guard held. A fix whose
// added app-code lines hold literals of that target's tuning fixtures (scripts/loop/memorize.mjs)
// is refused before anything is scored: reason "memorized tuning fixture", counts only.
//
// Exit codes: 0 keep (pull request opened, or --no-pr), 1 revert (a gate failed; no pull request),
// 2 broken (a step could not run), 3 interrupted (a signal or a crash; see below). On revert or
// broken the worktree stays for inspection and the ledger records the outcome. Records hold labels,
// shas and numbers only. See docs/agent-loop.md.
//
// The agent and the gates run inside a heavy-job slot (scripts/loop/slots.mjs) unless --no-slot.
// The command runs the fix in a worker process in its own process group and supervises it: SIGINT,
// SIGTERM, SIGHUP, a crash or the death of the parent that passed LOOP_FIX_PARENT stops the whole
// group (agent and gate commands included), then frees the slot, removes the base worktree, marks
// the head worktree interrupted for the next start's reaper and records the run as interrupted in
// the ledger (scripts/loop/runs.mjs).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LABEL } from "./contracts.mjs";
import { loopHome, saveFromDist } from "./history.mjs";
import { interruptRun, listRuns, updateState, writeJson } from "./runs.mjs";
import { acquireSlotSync } from "./slots.mjs";
import { COMMAND } from "./triage.mjs";
import { ledgerPath, readLedger, recordFixRun } from "./ledger.mjs";
import { groupScores, SPREAD_K } from "./score-cli.mjs";
import { TARGETS, guardCommands, guardPaths, guardVerdicts, guardsOf, isGuardRecord, protectedPaths } from "./targets.mjs";
import { fixtureSource, reasonOf as memorizedReason } from "./memorize.mjs";
import { DISCOVERY_SETS } from "../../tests/discovery-sets.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// The checkout whose worktrees and branches a run creates: this one, unless TOOLDRAWER_LOOP_ROOT
// names another (the crash-safety tests use a throwaway repo). The score gate always runs from ROOT.
export const REPO = process.env.TOOLDRAWER_LOOP_ROOT ? resolve(process.env.TOOLDRAWER_LOOP_ROOT) : ROOT;
export const EXIT = { keep: 0, revert: 1, broken: 2, interrupted: 3 };
export const PR_BASE = "dev";
export const APPROVAL_LABEL = "needs-owner-approval";
export const DEFAULT_MODEL = "claude-opus-5-5";
// Scores both sides always record: cheap, deterministic, and they cover tool discovery.
export const DEFAULT_SCORES = ["node tests/discovery-bench.mjs --scores", "node tests/discovery-bench.mjs --scores --holdout"];
// The gate itself. A fix that edits these could pass by weakening the check, so it is refused. The
// gates run from the fix's own tree, so this includes the npm scripts that define check:fast and the
// repro (package.json) and the lockfile.
// The measurement counts as the gate: score commands run each side's own copy of the bench, so a
// fix that edits the queries, references, fixtures or scoring could move its own score. The model
// adapters (scripts/bench/models.mjs) stay editable: making the bench call the app's shared code
// is a real fix. This is the one list of protected measuring sticks: loop:auto names the ones a
// target's score reads in its brief, and every run refuses all of them.
export const MEASURE_PATHS = ["tests/discovery-bench.mjs", "tests/discovery-sets.mjs", ...Object.keys(DISCOVERY_SETS).map(set => `tests/${set}/`), "scripts/bench/references/",
  "scripts/bench/guards.mjs", "scripts/bench/tasks/", "scripts/bench/image-metrics.mjs", "scripts/bench/image-tasks.mjs",
  "scripts/bench/quality-docs.mjs", "scripts/bench/references-docs.mjs", "scripts/bench/references-legacy.mjs",
  "scripts/bench/scores-docs.mjs", "scripts/bench/text-bench.mjs", "scripts/bench/text-quality.mjs", "scripts/bench/text-references.mjs",
  "scripts/bench/references.mjs", "scripts/bench/quality.mjs", "scripts/bench/metrics.mjs", "scripts/bench/scores.mjs",
  "scripts/bench/scorecard.mjs", "scripts/bench/tool-metrics.mjs", "scripts/bench/fixtures.mjs", "scripts/bench/tool-fixtures.mjs",
  "scripts/bench/browser.mjs", "scripts/bench/run.mjs", "scripts/bench/mcp-perf.mjs", "scripts/bench/mcp-perf-server.mjs",
  "scripts/bench/mcp-perf-app.mjs", "scripts/bench/mcp-perf-serve.mjs", "scripts/bench/mcp-perf-voice.mjs"];
// The agent's environment names its sealed paths; check:fast reads it (scripts/check-fast.mjs).
export const SEALED_ENV = "LOOP_FIX_SEALED";
const TEXT_OUTPUT_TEST = "tests/loop-text-output.test.mjs";
export const GATE_PATHS = [TEXT_OUTPUT_TEST, "scripts/loop/", "scripts/check-fast.mjs", "scripts/check.mjs", ".github/", ".claude/",
  "package.json", "package-lock.json", ...MEASURE_PATHS];

// ---- The fixer's permission set ----

// Commands the fixer may run without asking. Everything else is denied: --permission-mode dontAsk
// turns any prompt into a denial. Deny rules win over allow rules.
export const ALLOW_BASH = [
  "npm run check:fast", "npm run check", "npm test", "npm run qa", "npm run build:ui", "npm run bench:discovery",
  "npm run bench:models", "npm run score", "npm run score:collect", "npm run analytics:report", "npm run models",
  "node --test", "node tests/", "node scripts/loop/repro.mjs", "node scripts/check-fast.mjs",
  // A fix to a file the CLI package shares (src/tools/formats.js and others) must copy it there,
  // or check:fast's sync-cli-shared check fails. It writes only inside the worktree.
  "node scripts/sync-cli-shared.mjs",
  "git status", "git diff", "git log", "git show", "git blame", "git grep", "git ls-files", "git rev-parse",
  "ls", "cat", "head", "tail", "wc", "grep", "rg", "find", "sort", "uniq", "diff", "jq", "pwd", "which",
];
export const DENY_BASH = [
  "git push", "git commit", "git checkout", "git switch", "git reset", "git rebase", "git merge", "git worktree",
  "git remote", "git config", "git tag", "git branch", "git fetch", "git pull", "git clone", "git stash",
  "gh", "curl", "wget", "ssh", "scp", "rsync", "nc", "npx", "bunx", "wrangler", "npm publish", "npm install", "npm i",
  "npm ci", "npm run release", "npm run deploy", "npm run dev", "npm run telemetry:pull", "npm run loop:triage", "npm run loop:fix",
  "npm run verify:connectors", "npm run qa:fleet", "node scripts/release.mjs", "security", "sudo", "rm -rf /", "open",
];

// Distinctive names of sealed paths ("guards.mjs", "holdout-v3"), so a command that names one (such
// as `git show <rev>:<path>`, which reads Git's objects rather than the file) is refused too.
export const sealedTokens = paths => [...new Set(paths.map(p => p.replace(/\/$/, "").split("/").pop()).filter(Boolean))];
// Commands that would score or print a sealed set: the full check, the discovery bench over every
// set and a bench guard run. The runner runs the guards itself after the agent stops.
export const SEALED_DENY_BASH = ["npm run check", "npm run bench:discovery"];

// Path rules take //absolute/path. Edit rules cover Write too.
// protect: more paths the fix may not edit (a guarded target's protectedPaths). sealed: paths the
// agent may neither read nor edit (its guardPaths), in this worktree and in the runner's checkouts;
// Claude Code also applies Read deny rules to the Bash sandbox, so `cat` and a test that opens one
// fail too. With sealed paths, the loop home's other runs and score store are unreadable as well:
// they hold guard logs and values from earlier runs.
export function fixerSettings(worktree, { root = ROOT, protect = [], sealed = [], home = null, checkouts = [root] } = {}) {
  // "cmd" and "cmd *" match the command with or without arguments; a path prefix ("node tests/")
  // matches any file under it.
  const bash = list => list.flatMap(c => c.endsWith("/") ? [`Bash(${c}*)`] : [`Bash(${c})`, `Bash(${c} *)`]);
  // "//" + absolute path; "/**" for everything under a folder.
  const abs = (p, dir) => "/" + join(worktree, p) + (dir ? "/**" : "");
  const tree = "/" + worktree + "/**";
  const gate = [...new Set([...GATE_PATHS, ...protect, ...sealed])];
  const at = (dir, p) => "/" + join(dir, p.replace(/\/$/, "")) + (p.endsWith("/") ? "/**" : "");
  const unreadable = sealed.length ? [...new Set([worktree, ...checkouts].flatMap(dir => sealed.map(p => at(dir, p))))] : [];
  if (sealed.length && home) unreadable.push(at(home, "fix-runs/"), at(home, "scores/"));
  return {
    permissions: {
      defaultMode: "dontAsk",
      denyInsteadOfPrompting: true,
      disableBypassPermissionsMode: "disable",
      allow: [`Read(${tree})`, `Read(/${join(root, "node_modules")}/**)`, "Glob", "Grep", "TodoWrite", `Edit(${tree})`, ...bash(ALLOW_BASH)],
      deny: ["WebFetch", "WebSearch", "Agent", "Task", ...bash(DENY_BASH), `Edit(${abs(".git")})`, `Edit(${abs(".git", true)})`,
        ...gate.map(p => `Edit(${abs(p.replace(/\/$/, ""), p.endsWith("/"))})`),
        ...unreadable.map(p => `Read(${p})`),
        ...(sealed.length ? [...bash(SEALED_DENY_BASH), "Bash(*--guard*)", ...sealedTokens(sealed).map(t => `Bash(*${t}*)`)] : [])],
    },
    // check:fast in the agent's sandbox skips what reads a sealed path (scripts/check-fast.mjs).
    ...(sealed.length && { env: { [SEALED_ENV]: sealed.join(",") } }),
    // OS-level backstop for every Bash command: writes stay in the worktree (and the temp folder), no
    // network except local servers the QA flows start, and no retrying outside the sandbox.
    sandbox: {
      enabled: true,
      autoAllowBashIfSandboxed: false,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [], allowLocalBinding: true },
    },
  };
}

// guards: how many held-out guard checks gate the fix (never which values). sealed: their paths.
// protect: more paths the fix may not edit.
// memorize: the run refuses a fix that writes the target's tuning values into app code.
export function fixerPrompt({ brief, worktree, base, repro, scores, id, repeat = 1, measured = false, guards = 0, sealed = [], protect = [],
  memorize = false }) {
  const noEdit = [...new Set([...GATE_PATHS, ...protect, ...sealed])];
  return [
    `You are the fixer for ToolDrawer field finding ${id}. You work unattended in one git worktree: ${worktree}.`,
    "",
    "Rules:",
    "- Edit files only inside this worktree. Do not commit, push, open pull requests, release, deploy or use the network. The runner commits your work.",
    `- Do not edit ${noEdit.join(", ")}: the gate refuses any fix that touches them.`,
    ...(sealed.length ? [`- Do not read ${sealed.join(", ")}: they hold the held-out guard set, which you never see, and reads are denied. In your sandbox check:fast skips the tests and checks that read them; the runner runs them.`] : []),
    "- Follow AGENTS.md and the guides the brief lists. Use synthetic input, fictional names and example.com in tests.",
    "- Keep the change small and add or update a test that would have caught the problem.",
    "- If you change a file the CLI package shares (see scripts/sync-cli-shared.mjs), run `node scripts/sync-cli-shared.mjs` to copy it.",
    `- Run \`npm run check:fast -- --base ${base}\` before you stop. Your commands run in a sandbox with no network, so Worker checks that probe the model mirror (mcp-smoke's status check) fail there. The runner reruns check:fast outside the sandbox, and that run is the gate.`,
    ...(measured ? ["- The benchmark cannot run in your sandbox. The runner measured the base before you started: `dist/loop/base/` holds its score records (`scores/*.jsonl`) and bench outputs (`bench-*/results.json` keeps each case's scores and any text the model read). Find the cases that lose points there and fix for them."] : []),
    "",
    "After you stop, the runner keeps your change only when all of these hold:",
    repro ? `1. The repro command passes on your change: \`${repro}\`.` : "1. (No repro command: this is a score target, so only the scores below count.)",
    `2. \`npm run check:fast -- --base ${base}\` passes.`,
    `3. \`npm run score -- compare ${base.slice(0, 10)} <your commit>\` finds no regressed or missing score, after both sides run${repeat > 1 ? ` (${repeat} times each, compared by median)` : ""}: ${scores.map(s => "`" + s + "`").join(", ")}.`,
    repro ? "4. Something measurably improved: a score moved the better way, or the repro failed on the base and passes on your change."
      : "4. Something measurably improved: a score moved the better way, beyond its budget and the noise between repeats.",
    ...(guards ? [`5. ${guards === 1 ? "A held-out guard" : `${guards} held-out guards`} built from other cases, scored the same way after you stop, ${guards === 1 ? "is" : "are"} no worse than on the base. A change that only fits the cases you can see fails here: fix the tool for inputs like them in general.`] : []),
    ...(memorize ? [`${guards ? 6 : 5}. No line you add outside tests holds a value from the tuning cases: a name, an email, a merchant, a date, a total, a query or a sentence they contain. A lookup of the answers you can see is refused before anything is scored. Tests may use them.`] : []),
    "Otherwise nothing is kept. If you cannot find a safe fix, change nothing and say why.",
    "",
    "End with a short summary: the cause, the change, the tests you added and the commands you ran.",
    "",
    "The brief (also at dist/loop/brief.md in the worktree):",
    "",
    brief,
  ].join("\n");
}

// ---- Process helpers (injected in tests) ----

const tail = (s, n = 6) => String(s || "").trim().split("\n").slice(-n).join("\n").slice(-800);

// The variables that tie this process to its supervisor and loop:auto run. Commands the run starts
// (agent, repro, check:fast, scores) must not inherit them: a loop:fix or loop:auto that a gate's own
// tests start would otherwise take itself for this run's worker and skip its supervisor.
export const RUN_ENV = ["LOOP_FIX_WORKER", "LOOP_FIX_SUPERVISOR", "LOOP_FIX_PARENT", "LOOP_AUTO_RUN"];
export function commandEnv(env = {}, base = process.env) {
  const out = { ...base, ...env };
  for (const k of RUN_ENV) delete out[k];
  return out;
}

function spawnLogged(cmd, args, { cwd, env, timeout, log, input }) {
  mkdirSync(dirname(log), { recursive: true });
  const fd = openSync(log, "a");
  try {
    const r = spawnSync(cmd, args, { cwd, env: commandEnv(env), timeout, stdio: [input == null ? "ignore" : "pipe", fd, fd], input, killSignal: "SIGTERM" });
    const timedOut = r.error?.code === "ETIMEDOUT" || (r.signal === "SIGTERM" && timeout && r.status === null);
    return { status: r.status ?? 1, timedOut, error: r.error?.message };
  } finally { closeSync(fd); }
}

// root: the checkout whose node_modules a worktree may share.
export function defaultDeps({ root = ROOT } = {}) {
  const git = (cwd, ...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw Error(`git ${args[0]} failed: ${tail(r.stderr, 3)}`);
    return r.stdout.trim();
  };
  return {
    git,
    gitOk: (cwd, ...args) => spawnSync("git", args, { cwd, stdio: "ignore" }).status === 0,
    // A shell command from the brief or --score, in a worktree. The brief's commands passed triage's
    // COMMAND check (npm scripts only, no shell operators).
    sh: (command, { cwd, env, timeout, log }) => spawnLogged("/bin/sh", ["-c", command], { cwd, env, timeout, log }),
    install(worktree, { log }) {
      // Share the runner's node_modules when the lockfile matches; otherwise install fresh.
      for (const pkg of [".", "packages/tooldrawer"]) {
        const lock = join(worktree, pkg, "package-lock.json");
        if (!existsSync(lock) || existsSync(join(worktree, pkg, "node_modules"))) continue;
        const mine = join(root, pkg, "package-lock.json"), mods = join(root, pkg, "node_modules");
        if (existsSync(mods) && existsSync(mine) && sameDependencies(readFileSync(mine, "utf8"), readFileSync(lock, "utf8"))) {
          symlinkSync(mods, join(worktree, pkg, "node_modules"), "dir");
          continue;
        }
        const r = spawnLogged("npm", ["ci", "--no-audit", "--no-fund"], { cwd: join(worktree, pkg), timeout: 15 * 60000, log });
        if (r.status !== 0) throw Error(`npm ci failed in ${pkg}`);
      }
      return { modelCache: shareModelCache(worktree, modelCache({ root, git })) };
    },
    // env: what the agent's commands inherit (the sealed paths, for check:fast).
    agent({ cwd, prompt, settings, model, maxTurns, maxBudgetUsd, timeout, log, agentCmd, env = {} }) {
      if (agentCmd) {
        const promptFile = join(dirname(log), "prompt.md");
        writeFileSync(promptFile, prompt);
        return spawnLogged(agentCmd, [], { cwd, timeout, log, env: { ...env, LOOP_FIX_PROMPT: promptFile, LOOP_FIX_SETTINGS: settings, LOOP_FIX_WORKTREE: cwd } });
      }
      const args = ["-p", "--model", model, "--output-format", "json", "--max-turns", String(maxTurns),
        "--permission-mode", "dontAsk", "--permission-prompts", "none", "--settings", settings,
        "--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands",
        ...(maxBudgetUsd ? ["--max-budget-usd", String(maxBudgetUsd)] : [])];
      const r = spawnLogged("claude", args, { cwd, timeout, log, input: prompt, env });
      const out = agentResult(readFileSync(log, "utf8"));
      return { ...r, result: out, status: r.status === 0 && out && !out.is_error ? 0 : r.status || 1 };
    },
    // The comparison runs from the runner's checkout, so a fix cannot change its own gate.
    // It uses the repo's budgets (scripts/loop/budgets.mjs), never a file the caller passes.
    compare: (baseFile, headFile, { log }) => {
      const r = spawnSync(process.execPath, [join(ROOT, "scripts/loop/score-cli.mjs"), "compare", baseFile, headFile, "--json"],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      writeFileSync(log, (r.stdout || "") + (r.stderr || ""));
      let json = null;
      try { json = JSON.parse(r.stdout); } catch { /* bad input: status 2 */ }
      return { status: r.status ?? 2, json };
    },
    // The memorization check runs from the runner's checkout too, with its own fixtures.
    memorize: ({ repo, base, head, source, log }) => {
      const what = source.task ? ["--task", source.task] : ["--set", source.set];
      const r = spawnSync(process.execPath, [join(ROOT, "scripts/loop/memorize.mjs"), ...what, "--repo", repo, "--base", base, "--head", head, "--json"],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      writeFileSync(log, (r.stdout || "") + (r.stderr || ""));
      let json = null;
      try { json = JSON.parse(r.stdout); } catch { /* the check could not run: status 2 */ }
      return { status: r.status ?? 2, json };
    },
    gh: (cwd, ...args) => {
      const r = spawnSync("gh", args, { cwd, encoding: "utf8" });
      return { status: r.status ?? 1, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
    },
  };
}

// Model tests (Kokoro compact, Moonshine) read pinned files from dist/qa-models and skip when they
// are missing, so in a fresh worktree a fix to a decoder would pass check:fast untested. The files
// are named by their SHA-256 and only read, so both worktrees share one cache: TOOLDRAWER_MODEL_CACHE,
// else the runner's checkout, else the main checkout (`npm run models -- --cache` fills it).
export function modelCache({ root = ROOT, env = process.env, git } = {}) {
  const main = () => { try { return join(dirname(resolve(root, git(root, "rev-parse", "--git-common-dir"))), "dist/qa-models"); } catch { return null; } };
  for (const dir of [env.TOOLDRAWER_MODEL_CACHE, join(root, "dist/qa-models"), git && main()])
    if (dir && existsSync(dir) && readdirSync(dir).length) return resolve(dir);
  return null;
}

export function shareModelCache(worktree, cache) {
  const link = join(worktree, "dist/qa-models");
  if (!cache || existsSync(link)) return null;
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(cache, link, "dir");
  return cache;
}

// Two package-lock.json texts install the same packages: equal apart from the root package's own version.
export function sameDependencies(a, b) {
  const strip = text => {
    try {
      const j = JSON.parse(text);
      delete j.version;
      if (j.packages?.[""]) delete j.packages[""].version;
      return JSON.stringify(j);
    } catch { return null; }
  };
  const x = strip(a);
  return x !== null && x === strip(b);
}

// The last JSON result object claude -p --output-format json printed.
export function agentResult(text) {
  const lines = String(text || "").trim().split("\n").reverse();
  for (const l of lines) {
    if (!l.startsWith("{")) continue;
    try { const j = JSON.parse(l); if (j.type === "result") return j; } catch { /* keep looking */ }
  }
  return null;
}

// The unit test files a failed check:fast run names, when only a few unit test files failed and
// every check passed. Null otherwise.
export const MAX_RERUN = 3;
export function failedUnitTests(log) {
  const line = String(log || "").split("\n").reverse().find(l => l.startsWith("Failed: "));
  if (!line) return null;
  const names = line.slice(8).split(",").map(s => s.trim()).filter(Boolean);
  const unit = /^tests\/(?:voice-loop\/)?[A-Za-z0-9_.-]+\.test\.mjs$/;
  return names.length && names.length <= MAX_RERUN && names.every(n => unit.test(n)) ? names : null;
}
const readLog = file => { try { return readFileSync(file, "utf8"); } catch { return ""; } };

// ---- The target's own move ----

// Budgets say how far a score may drift the wrong way before compare calls it a regression (10%
// for bytes and times, 100 ms for Blur Faces). As the bar for an improvement they are too high: a
// fix that cuts the chat panel by 5% is real when repeats show the bytes do not wobble. So for the
// target score only, a move the better way counts when it clears the noise measured between
// repeats on both sides (SPREAD_K robust deviations of the difference, as compare uses). It needs
// at least two repeats a side; with one, only compare's own "improved" counts.
// A no-op comment moved the chat panel by 1 byte in 245 KB, steady across repeats, so the target
// must also gain at least this share of its base value. A fixer's build change cut the same panel
// by 918 bytes (0.37%), deterministic: real, so the floor sits well below that. --min-gain sets it.
export const MIN_TARGET_GAIN = 0.002;
// target: "<check>/<metric>". compareRows: score compare's rows, whose own "improved" also counts.
// Returns the target's rows: { key, base, head, delta, noise, n_base, n_head, improved }.
export function targetMoves(baseRecords, headRecords, target, compareRows = [], minGain = MIN_TARGET_GAIN) {
  const [check, metric] = splitTarget(target);
  const B = groupScores(baseRecords), H = groupScores(headRecords);
  const out = [];
  for (const [key, h] of H) {
    if (h.check !== check || h.metric !== metric) continue;
    const b = B.get(key);
    if (!b || b.median === null || h.median === null) continue;
    const delta = h.median - b.median;
    const enough = b.values.length >= 2 && h.values.length >= 2;
    const noise = enough ? SPREAD_K * Math.hypot(b.sigma, h.sigma) : null;
    const eps = 1e-9 * Math.max(1, Math.abs(b.median), Math.abs(h.median));
    const better = h.better === "higher" ? delta > 0 : h.better === "lower" ? delta < 0 : false;
    const big = Math.abs(delta) >= minGain * Math.abs(b.median) - eps;
    const compared = compareRows.find(r => r.key === key)?.status === "improved";
    // Tight repeats in a single session cannot rule out drift between sessions.
    const evidence = h.unit === "ms" ? enough && compared : compared || (enough && Math.abs(delta) > noise + eps);
    out.push({ key, base: b.median, head: h.median, delta, noise, n_base: b.values.length, n_head: h.values.length,
      improved: better && big && evidence });
  }
  return out;
}

export function splitTarget(target) {
  const i = String(target || "").indexOf("/");
  const check = String(target).slice(0, i), metric = String(target).slice(i + 1);
  if (i < 1 || !LABEL.test(check) || !LABEL.test(metric)) throw Error("--target must be <check>/<metric>, such as bench.spreadsheet/cell_f1.dense");
  return [check, metric];
}

const readRecords = file => readFileSync(file, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

// Copy what score commands wrote under a side's dist/ (score records, bench results and mcp-perf
// reports) to dest. Returns the number of files copied. Guard outputs (dist/guard-<port>/) are never
// copied, and score files lose every guard record (isGuard), so dist/loop/base/ shows none.
export function copyMeasurements(dist, dest, { isGuard = r => isGuardRecord(r) } = {}) {
  if (!existsSync(dist)) return 0;
  let n = 0;
  for (const name of readdirSync(dist)) {
    if (!/^(?:scores|mcp-perf|bench-\d+)$/.test(name)) continue;
    cpSync(join(dist, name), join(dest, name), { recursive: true });
    n += readdirSync(join(dist, name)).length;
  }
  const scores = join(dest, "scores");
  if (existsSync(scores)) for (const f of readdirSync(scores).filter(f => f.endsWith(".jsonl"))) withoutGuards(join(scores, f), join(scores, f), isGuard);
  return n;
}

// Write the score records of file that are not guard records to out. Returns how many it dropped.
export function withoutGuards(file, out, isGuard = r => isGuardRecord(r)) {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  const kept = lines.filter(l => { try { return !isGuard(JSON.parse(l)); } catch { return true; } });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, kept.map(l => l + "\n").join(""));
  return lines.length - kept.length;
}

// ---- Brief parsing ----

// The first runnable command in the brief's Reproduce section.
export function reproFromBrief(brief) {
  const section = brief.split(/^## /m).find(s => s.startsWith("Reproduce")) || "";
  for (const m of section.matchAll(/```sh\n([\s\S]*?)```/g)) {
    const cmd = m[1].trim().split("\n")[0].trim();
    if (COMMAND.test(cmd)) return cmd;
  }
  return null;
}

// ---- Run ----

const branchSafe = id => id.replace(/[^a-z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const stampOf = now => now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z").toLowerCase();

export function runFix(opts, deps = defaultDeps()) {
  const { id, root = REPO, base: baseRef = "origin/" + PR_BASE, ledger = ledgerPath(), home = loopHome(), port = process.env.QA_PORT || "9116",
    model = DEFAULT_MODEL, maxTurns = 60, timeoutMin = 40, stepTimeoutMin = 30, maxBudgetUsd = 25, agentCmd, pr = true,
    slot = true, autoRun = process.env.LOOP_AUTO_RUN, extraScores = [], repeat = 1, target, minGain = MIN_TARGET_GAIN,
    targets = TARGETS, now = new Date(), log: say = () => {} } = opts;
  if (!LABEL.test(id || "")) throw Error("Expected a finding id");
  const entryOf = readLedger(ledger).get(id);
  if (!entryOf) throw Error(`No ledger entry for ${id}. Run npm run loop:triage first.`);
  if (["wont_fix", "verified_in_field", "verified"].includes(entryOf.status)) throw Error(`${id} is ${entryOf.status}; nothing to fix`);
  const briefPath = resolve(root, opts.brief || entryOf.brief || join("dist/loop/briefs", id + ".md"));
  if (!existsSync(briefPath)) throw Error("No brief at " + briefPath);
  const brief = readFileSync(briefPath, "utf8");
  // A score target (--score given) needs no repro: its score is the evidence. A field finding does.
  const reproRaw = opts.repro || reproFromBrief(brief);
  if (!reproRaw && !extraScores.length) throw Error("The brief has no runnable repro command. Pass --repro \"npm run ...\" or --score \"<command>\".");
  if (reproRaw && !COMMAND.test(reproRaw)) throw Error("--repro must be an npm run command without shell operators");
  if (!/^\d{4,5}$/.test(String(port))) throw Error("--port must be a number");
  if (!(Number.isInteger(repeat) && repeat >= 1 && repeat <= 9)) throw Error("--repeat must be a whole number from 1 to 9");
  if (target) splitTarget(target);
  if (!(minGain >= 0 && minGain < 1)) throw Error("--min-gain must be a fraction from 0 to 1, such as 0.002");
  const repro = reproRaw ? reproRaw.replaceAll("{port}", String(port)) : null;
  const scores = [...DEFAULT_SCORES, ...extraScores];
  // The hill-climb target whose guards gate this fix: --guard, else the score target the ledger
  // entry was briefed for. Read from the runner's own catalog, never the fix's.
  const guardId = opts.guard ?? (entryOf.source === "score" ? entryOf.target_id : null);
  const guardTarget = guardId ? targets.find(t => t.id === guardId) ?? null : null;
  if (opts.guard && !guardTarget) throw Error(`--guard ${opts.guard} is not a hill-climb target in scripts/loop/targets.mjs`);
  const guards = guardTarget ? guardsOf(guardTarget) : [];
  const sealed = guards.length ? guardPaths(guardTarget) : [];
  // Include generic bench thresholds and field briefs, not only named hill climbs.
  const textTarget = [guardTarget?.tool, entryOf.target?.tool, entryOf.cohort?.tool].some(
    tool => tool === "transcribe" || tool === "translate-subtitles"
  ) || /^bench\.(transcribe(-hard)?|translate-subtitles)\//.test(target ?? "");
  if (textTarget) sealed.push(TEXT_OUTPUT_TEST);
  const protect = guardTarget ? protectedPaths(guardTarget) : [];
  const gatePaths = [...new Set([...GATE_PATHS, ...protect])];
  const isGuard = r => isGuardRecord(r, targets);

  const runId = `${branchSafe(id)}-${stampOf(now)}`;
  const runDir = join(home, "fix-runs", runId);
  const headDir = join(home, "worktrees", runId);
  const baseDir = join(home, "worktrees", runId + "-base");
  mkdirSync(runDir, { recursive: true });
  // Registered before anything is created, so a kill at any point leaves a run the reaper can clean.
  writeJson(join(runDir, "state.json"), { run: runId, id, pid: process.pid, host: os.hostname(), started: new Date().toISOString(),
    status: "running", step: "base", head_dir: headDir, base_dir: baseDir, base: null, branch: null, slot: null,
    ...(autoRun && { auto_run: autoRun }) });
  const stage = (step, patch) => updateState(runDir, { step, ...patch });
  let held = null;
  const logs = name => join(runDir, name + ".log");
  const summary = { id, run: runId, started: new Date().toISOString(), finished: null, verdict: null, step: null, reason: null, base: null,
    head: null, branch: null, pr: null, worktree: headDir, run_dir: runDir, gates: {}, compare: null,
    ...(guardTarget && { guard_target: guardTarget.id }), guards: null, memorize: null };

  const finish = (verdict, step, reason) => {
    Object.assign(summary, { verdict, step, reason, finished: new Date().toISOString() });
    if (held) { held.release(); held = null; }
    if (existsSync(baseDir)) { try { deps.git(root, "worktree", "remove", "--force", baseDir); } catch { /* left for inspection */ } }
    if (verdict === "keep" && summary.pr && existsSync(headDir)) {
      try { deps.git(root, "worktree", "remove", "--force", headDir); summary.worktree = null; } catch { /* keep it */ }
    }
    writeFileSync(join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
    updateState(runDir, { status: "done", verdict, step, slot: null });
    // keep with a pull request moves the entry to fix_pr_open, revert to reverted (ledger.mjs).
    recordFixRun({ ledger, id, now, run: { run: runId, verdict, step, base: summary.base, head: summary.head, branch: summary.branch,
      ...(verdict === "revert" && { reason }), ...(summary.pr && { pr: summary.pr.number }), ...(summary.compare && { counts: summary.compare.counts }),
      ...(summary.guards && { guards_held: summary.guards.held, guards: summary.guards.rows.map(guardRow) }),
      ...(summary.memorize && { memorize: { literals: summary.memorize.literals, hits: summary.memorize.hits, files: summary.memorize.files } }) } });
    return { code: EXIT[verdict], ...summary };
  };
  const broken = (step, reason) => finish("broken", step, reason);
  const revert = (step, reason) => finish("revert", step, reason);

  // 1. Base and branch
  try {
    if (/^origin\//.test(baseRef)) deps.git(root, "fetch", "origin", baseRef.slice(7));
    summary.base = deps.git(root, "rev-parse", "--verify", baseRef + "^{commit}");
  } catch (e) { return broken("base", e.message); }
  let branch = `loop/fix-${branchSafe(id)}`;
  for (let i = 2; deps.gitOk(root, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch) ||
    deps.gitOk(root, "ls-remote", "--exit-code", "--heads", "origin", branch); i++) branch = `loop/fix-${branchSafe(id)}-${i}`;
  summary.branch = branch;
  stage("worktree", { base: summary.base, branch });
  say(`base ${summary.base.slice(0, 10)} (${baseRef}), branch ${branch}`);

  // 2. Worktrees, dependencies and the brief
  try {
    mkdirSync(dirname(headDir), { recursive: true });
    deps.git(root, "worktree", "add", "-b", branch, headDir, summary.base);
    deps.git(root, "worktree", "add", "--detach", baseDir, summary.base);
    const shared = deps.install(headDir, { log: logs("install") });
    deps.install(baseDir, { log: logs("install") });
    summary.model_cache = shared?.modelCache ? "shared" : "none";
    if (shared?.modelCache) say("model cache shared: " + shared.modelCache);
    mkdirSync(join(headDir, "dist/loop"), { recursive: true });
    copyFileSync(briefPath, join(headDir, "dist/loop/brief.md"));
  } catch (e) { return broken("worktree", e.message); }
  say(`worktree ${headDir}`);

  // 3. The agent and the gates hold a heavy-job slot (so does measuring the base, which runs the bench).
  if (slot) {
    stage("slot");
    try {
      held = (deps.acquireSlot || acquireSlotSync)({ owner: `loop:fix ${id}`, home,
        onWait: slots => say("all heavy-job slots are taken; waiting (" + slots.map(s => s.owner ?? "slot-" + s.slot).join(", ") + ")") });
    } catch (e) { return broken("slot", e.message); }
    say(`slot-${held.slot}`);
  }

  // 3a. A score target's benchmark needs Chrome, model downloads or the network, none of which the
  // agent's sandbox has. So the runner measures the base once first and hands the agent what it
  // wrote: score records and bench outputs (per-case text in dist/bench-*/results.json). The gate
  // below measures both sides again from scratch, so this run only informs the fix.
  const timeout = stepTimeoutMin * 60000;
  const env = { QA_PORT: String(port) };
  let measured = false;
  if (target) {
    stage("measure-base", held ? { slot: held.slot } : {});
    for (const [i, cmd] of extraScores.entries()) {
      const r = deps.sh(cmd, { cwd: baseDir, env, timeout, log: logs(`measure-base-${i}`) });
      if (r.status !== 0) say(`measuring the base: score command ${i + 1} exited ${r.status}${r.timedOut ? " (timed out)" : ""}`);
    }
    measured = copyMeasurements(join(baseDir, "dist"), join(headDir, "dist/loop/base"), { isGuard }) > 0;
    say(measured ? "base measured for the agent: dist/loop/base" : "measuring the base wrote nothing for the agent");
  }

  // 3b. The agent
  stage("agent", held ? { slot: held.slot } : {});
  const settings = join(runDir, "settings.json");
  writeFileSync(settings, JSON.stringify(fixerSettings(headDir, { root, protect, sealed, home, checkouts: [...new Set([root, ROOT])] }), null, 2) + "\n");
  const source = fixtureSource(guardTarget);
  const prompt = fixerPrompt({ brief, worktree: headDir, base: summary.base, repro, scores, id, repeat, measured, guards: guards.length, sealed, protect,
    memorize: Boolean(source) });
  if (guards.length) say(`${guards.length} held-out guard(s) of ${guardTarget.id}: sealed from the agent, scored after it stops`);
  say(agentCmd ? `agent ${agentCmd}` : `agent claude -p --model ${model} --max-turns ${maxTurns}`);
  const a = deps.agent({ cwd: headDir, prompt, settings, model, maxTurns, maxBudgetUsd, timeout: timeoutMin * 60000, log: logs("agent"), agentCmd,
    env: sealed.length ? { [SEALED_ENV]: sealed.join(",") } : {} });
  summary.gates.agent = { status: a.status, ...(a.timedOut && { timed_out: true }),
    ...(a.result && { turns: a.result.num_turns, cost_usd: a.result.total_cost_usd, subtype: a.result.subtype }) };
  if (a.timedOut) return broken("agent", `agent timed out after ${timeoutMin} min`);
  // The provider can report subtype "success" on a failed request. Keep only a fixed
  // classification, never its free-form response, and let the batch defer queued jobs.
  if (a.result?.api_error === "usage_limit_reached" || a.result?.error_type === "rate_limit_error") {
    summary.gates.agent.limited = true;
    return broken("agent", "agent usage limit reached");
  }
  if (a.status !== 0) return broken("agent", `agent exited ${a.status}${a.result?.subtype ? " (" + a.result.subtype + ")" : ""}`);
  summary.agent_summary = a.result?.result ? String(a.result.result).slice(0, 4000) : null;

  // 4. Commit what the agent changed
  stage("commit");
  try {
    if (deps.git(headDir, "status", "--porcelain")) {
      deps.git(headDir, "add", "-A");
      deps.git(headDir, "-c", "user.name=ToolDrawer loop", "-c", "user.email=loop@example.com", "commit", "-q", "-m",
        `Fix ${id} (loop:fix)\n\nMade by the loop:fix agent from the triage brief. Gated by the repro, check:fast and score compare.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`);
    }
    summary.head = deps.git(headDir, "rev-parse", "HEAD");
  } catch (e) { return broken("commit", e.message); }
  if (summary.head === summary.base) return revert("change", "the agent changed nothing");
  const changed = deps.git(headDir, "diff", "--name-only", summary.base, summary.head).split("\n").filter(Boolean);
  summary.changed = changed.length;
  const gate = changed.filter(f => gatePaths.some(p => p.endsWith("/") ? f.startsWith(p) : f === p));
  if (gate.length) return revert("gate-files", "the fix edits the gate: " + gate.join(", "));
  say(`head ${summary.head.slice(0, 10)}, ${changed.length} files changed`);

  // Check the actual panel output even if check:fast would select only the adapter tests.
  if (textTarget || changed.some(file => /^src\/tools\/(transcribe(-chunks)?|subtitle-cues|workflow-audio)\.js$/.test(file))) {
    stage("text-output");
    const result = deps.sh("node --test " + TEXT_OUTPUT_TEST, { cwd: headDir, env, timeout, log: logs("text-output") });
    if (result.timedOut || result.error || ![0, 1].includes(result.status))
      return broken("text-output", "the text preservation checks could not run");
    summary.gates.text_output = result.status === 0 ? "pass" : "fail";
    if (result.status !== 0) return revert("text-output", "the transcript or subtitle output failed preservation checks");
  }

  // 4b. Memorization: did the fix write its target's tuning cases into app code? Guards cannot see
  // it (a lookup of the visible answers leaves them flat), so it is refused here, before any
  // scoring. The check runs from the runner's checkout; the record keeps counts only.
  if (source) {
    stage("memorize");
    const m = deps.memorize({ repo: root, base: summary.base, head: summary.head, source, log: logs("memorize") });
    if (m.status === 2 || !m.json) return broken("memorize", "the memorization check could not run");
    const j = m.json;
    summary.memorize = { source: j.source, literals: j.literals, scanned: j.scanned, added_lines: j.added_lines, hits: j.hits, files: j.files,
      by_file: j.by_file };
    say(`memorization check: ${j.hits} of ${j.literals} tuning literals in ${j.scanned} app files`);
    if (j.hits) return revert("memorize", memorizedReason(j));
  }

  // 5. Repro: must pass on head; on base it is evidence. A score target has none. A repro that is
  // also a score command (a bench brief) is judged by that score run's exit, not run twice more.
  stage("repro", { head: summary.head });
  const reproIsScore = Boolean(repro) && scores.includes(repro);
  if (reproIsScore) summary.gates.repro = { command: repro, head: "pending", base: "pending", from_scores: true };
  else if (repro) {
    const rh = deps.sh(repro, { cwd: headDir, env, timeout, log: logs("repro-head") });
    const rb = deps.sh(repro, { cwd: baseDir, env, timeout, log: logs("repro-base") });
    summary.gates.repro = { command: repro, head: rh.status === 0 ? "pass" : "fail", base: rb.status === 0 ? "pass" : "fail" };
    say(`repro head ${summary.gates.repro.head}, base ${summary.gates.repro.base}`);
    if (rh.status !== 0) return revert("repro", "the repro command fails on the fix");
  } else summary.gates.repro = { command: null, head: "none", base: "none" };

  // 6. Fast check on head, against the base
  stage("check-fast");
  const cf = deps.sh(`npm run check:fast -- --base ${summary.base} --no-scores`, { cwd: headDir, env, timeout, log: logs("check-fast") });
  summary.gates.check_fast = cf.status === 0 ? "pass" : "fail";
  if (cf.status !== 0) {
    // A few failed unit test files get one rerun on their own, so a timing flake does not throw
    // away a fix. A pass on rerun is reported in the pull request; checks are never rerun.
    const failed = failedUnitTests(readLog(logs("check-fast")));
    if (failed?.length) {
      const again = deps.sh("node --test " + failed.join(" "), { cwd: headDir, env, timeout, log: logs("check-fast-retry") });
      if (again.status === 0) { summary.gates.check_fast = "pass after rerun"; summary.gates.flaky = failed; }
    }
  }
  say(`check:fast ${summary.gates.check_fast}${summary.gates.flaky ? " (" + summary.gates.flaky.join(", ") + ")" : ""}`);
  if (!summary.gates.check_fast.startsWith("pass")) return revert("check-fast", "npm run check:fast failed");

  // 7. Scores on both sides, fresh, then the comparison. With --repeat the sides alternate
  // (base, head, base, head...) so load on a shared machine lands on both, and compare reads the
  // repeats as one median with a spread.
  stage("scores");
  const files = {};
  const sides = [["base", baseDir, summary.base], ["head", headDir, summary.head]];
  const reproExit = {};
  for (const [, dir] of sides) rmSync(join(dir, "dist/scores"), { recursive: true, force: true });
  for (let k = 0; k < repeat; k++) {
    for (const [side, dir] of sides) {
      for (const [i, cmd] of scores.entries()) {
        const r = deps.sh(cmd, { cwd: dir, env, timeout, log: logs(`scores-${side}-${i}${repeat > 1 ? "-" + (k + 1) : ""}`) });
        if (r.timedOut) return broken("scores", `score command ${i + 1} timed out on ${side} after ${stepTimeoutMin} min`);
        if (reproIsScore && cmd === repro && !(side in reproExit)) reproExit[side] = r.status;
        if (r.status !== 0) say(`score command ${i + 1} exited ${r.status} on ${side} (its scores still count)`);
      }
    }
  }
  if (reproIsScore) {
    Object.assign(summary.gates.repro, { head: reproExit.head === 0 ? "pass" : "fail", base: reproExit.base === 0 ? "pass" : "fail" });
    say(`repro (first score run) head ${summary.gates.repro.head}, base ${summary.gates.repro.base}`);
    if (reproExit.head !== 0) return revert("repro", "the repro command fails on the fix");
  }
  for (const [side, dir, sha] of sides) {
    files[side] = join(dir, "dist/scores", sha + ".jsonl");
    if (!existsSync(files[side])) return broken("scores", `no scores were written for ${side} ${sha.slice(0, 10)}`);
    try { saveFromDist(sha, { dist: join(dir, "dist/scores"), store: join(home, "scores") }); } catch (e) { say("could not save scores to the store: " + e.message); }
  }
  // Guard records never enter the comparison, even when a --score command wrote some: they are
  // judged by guardVerdicts below, after everything else passed.
  const compared = { ...files };
  for (const side of ["base", "head"]) {
    const out = join(runDir, "compare", side, files[side].split("/").pop());
    if (withoutGuards(files[side], out, isGuard) > 0) compared[side] = out;
  }
  const c = deps.compare(compared.base, compared.head, { log: logs("compare") });
  if (c.status === 2 || !c.json) return broken("compare", "score compare could not read the scores");
  summary.compare = { verdict: c.json.verdict, counts: c.json.counts, rows: c.json.rows };
  say(`score compare: ${c.json.verdict} ${JSON.stringify(c.json.counts)}`);
  if (target) {
    try { summary.target = { score: target, rows: targetMoves(readRecords(files.base), readRecords(files.head), target, c.json.rows, minGain) }; }
    catch (e) { return broken("compare", "could not read the target's scores: " + e.message); }
    if (!summary.target.rows.length) return broken("compare", `no score for --target ${target} on both sides`);
    say(`target ${target}: ` + summary.target.rows.map(r => `${num(r.base)} -> ${num(r.head)}${r.noise === null ? "" : " (noise " + num(r.noise) + ")"}${r.improved ? " improved" : ""}`).join("; "));
  }
  if (c.status !== 0 || c.json.verdict !== "keep") return revert("compare", `${c.json.counts.regressed} regressed, ${c.json.counts.missing} missing`);
  // What counts as evidence. With --target, only the target's own move (or a repro the fix turned
  // green): on a shared machine a run of 400 timings always has a few that drift the better way.
  // Without one, any improved score except a timing measured once a side, which cannot tell a
  // change from noise.
  const evidence = summary.gates.repro.base === "fail" ? ["repro"]
    : target ? summary.target.rows.filter(r => r.improved).map(r => r.key)
      : c.json.rows.filter(r => r.status === "improved" && !(r.unit === "ms" && Math.min(r.n_base, r.n_head) < 2)).map(r => r.key);
  summary.evidence = evidence.slice(0, 20);
  if (!evidence.length) return revert("improvement", "nothing measurably improved: " + (target ? `the target ${target} did not move the better way beyond noise and ${+(minGain * 100).toFixed(3)}%`
    : "no score moved the better way beyond its budget (timings measured once a side do not count)") + (repro ? ", and the repro passed on the base too" : ""));

  // 7b. Held-out guards, last: their commands run only now that the agent has stopped, on both
  // sides, still inside the slot. Their outputs are deleted from both worktrees once read, so a
  // kept worktree or a later fixer never finds them. Every guard must hold; one that wrote no value
  // fails.
  if (guards.length) {
    stage("guards");
    for (const [side, dir] of sides) {
      for (const [i, cmd] of guardCommands([guardTarget]).entries()) {
        const r = deps.sh(cmd, { cwd: dir, env, timeout, log: logs(`guard-${side}-${i}`) });
        if (r.timedOut) return broken("guards", `guard command ${i + 1} timed out on ${side} after ${stepTimeoutMin} min`);
        if (r.status !== 0) say(`guard command ${i + 1} exited ${r.status} on ${side} (its values still count)`);
      }
      removeGuardOutputs(dir);
    }
    for (const [, dir, sha] of sides) {
      try { saveFromDist(sha, { dist: join(dir, "dist/scores"), store: join(home, "scores") }); } catch (e) { say("could not save guard scores to the store: " + e.message); }
    }
    const v = guardVerdicts(guardTarget, readRecords(files.base), readRecords(files.head));
    summary.guards = { target: guardTarget.id, held: v.held, rows: v.rows.map(guardRow) };
    say("guards: " + v.rows.map(r => `${r.check} ${r.metric} ${num(r.base)} -> ${num(r.head)} ${r.verdict}`).join("; "));
    if (!v.held) {
      const bad = v.rows.filter(r => r.verdict !== "held");
      const what = bad.some(r => r.verdict === "regressed") ? "guard regressed" : "guard unmeasured";
      return revert("guards", (what + ": " + bad.map(r => `${r.check} ${r.metric} ${num(r.base)} to ${num(r.head)}`).join(", ")).slice(0, 200));
    }
  }

  // 8. Keep: push and open a pull request for the owner. Never merge.
  if (held) { held.release(); held = null; }
  stage("push", { slot: null });
  if (!pr) return finish("keep", "done", "kept; --no-pr");
  if ([PR_BASE, "main"].includes(branch)) return broken("push", "refusing to push " + branch);
  try { deps.git(headDir, "push", "-u", "origin", `${branch}:refs/heads/${branch}`); } catch (e) { return broken("push", e.message); }
  const lbl = deps.gh(headDir, "label", "create", APPROVAL_LABEL, "--color", "FBCA04", "--force",
    "--description", "Opened by loop:fix. The owner reviews and merges; the loop never merges.");
  if (lbl.status !== 0) return broken("pr", "could not create the approval label: " + tail(lbl.stderr, 2));
  const bodyFile = join(runDir, "pr-body.md");
  writeFileSync(bodyFile, prBody({ ...summary, brief, repro, scores, repeat, entry: entryOf }));
  const created = deps.gh(headDir, "pr", "create", "--base", PR_BASE, "--head", branch, "--title", prTitle(id, entryOf),
    "--body-file", bodyFile, "--label", APPROVAL_LABEL);
  const url = created.stdout.split("\n").find(l => /^https:\/\/\S+\/pull\/\d+$/.test(l.trim()))?.trim();
  if (created.status !== 0 || !url) return broken("pr", "gh pr create failed: " + tail(created.stderr, 2));
  summary.pr = { url, number: Number(url.split("/").pop()) };
  say(`pull request ${url}`);
  return finish("keep", "done", "kept; pull request waits for the owner");
}

// A guard verdict row as the summary, ledger and pull request keep it: labels and numbers only.
const guardRow = r => ({ check: r.check, tool: r.tool ?? null, metric: r.metric, base: r.base, head: r.head,
  ...(r.delta !== undefined && { delta: r.delta }), tolerance: r.tolerance, verdict: r.verdict });

// Delete what guard commands wrote besides score records (dist/guard-<port>/: per-case outputs).
export function removeGuardOutputs(dir) {
  const dist = join(dir, "dist");
  if (!existsSync(dist)) return 0;
  const gone = readdirSync(dist).filter(n => /^guard-/.test(n));
  for (const n of gone) rmSync(join(dist, n), { recursive: true, force: true });
  return gone.length;
}

// ---- Pull request text: labels, shas and numbers only ----

export const prTitle = (id, entry) => entry?.source === "score"
  ? `loop:auto ${id}: improve ${entry.metric}` : `loop:fix ${id}: ${entry?.metric ?? "finding"} back toward baseline`;

const num = v => v === null || v === undefined ? "-" : Number.isInteger(v) ? String(v) : String(+Number(v).toPrecision(4));
// Rows that moved, then one line for the rest.
export function scoresTable(rows, { limit = 60 } = {}) {
  const shown = rows.filter(r => r.status !== "unchanged").slice(0, limit);
  const rest = rows.length - shown.length;
  return ["| Status | Check | Tool | Metric | Base | Head | Change |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...shown.map(r => `| ${r.status} | ${r.check} | ${r.tool ?? "-"} | ${r.metric} | ${num(r.base)} | ${num(r.head)} | ${r.delta === null ? "-" : (r.delta > 0 ? "+" : "") + num(r.delta)} |`),
    ...(rest ? [`| … | ${rest} more ${rest === rows.filter(r => r.status === "unchanged").length ? "unchanged " : ""}rows | | | | | |`] : [])].join("\n");
}

export function guardsTable(rows) {
  return ["| Verdict | Check | Tool | Metric | Base | Head | Tolerance |", "| --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(r => `| ${r.verdict} | ${r.check} | ${r.tool ?? "-"} | ${r.metric} | ${num(r.base)} | ${num(r.head)} | ${num(r.tolerance)} |`)].join("\n");
}

export function prBody(s) {
  const c = s.compare;
  return [
    `Opened by \`npm run loop:fix -- ${s.id}\`. **Needs owner approval.** The loop never merges; review the change and merge it yourself, or close it.`,
    "",
    "## Verdict",
    "",
    `**KEEP.** \`npm run score -- compare ${s.base.slice(0, 10)} ${s.head.slice(0, 10)}\`: ${Object.entries(c.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ")}.`,
    "",
    "| Gate | Result |", "| --- | --- |",
    s.repro ? `| Repro \`${s.repro}\` | head ${s.gates.repro.head}, base ${s.gates.repro.base} |` : "| Repro | none: a score target |",
    `| \`npm run check:fast -- --base ${s.base.slice(0, 10)}\` | ${s.gates.check_fast}${s.gates.flaky ? ": " + s.gates.flaky.map(f => "`" + f + "`").join(", ") + " failed once, passed when rerun alone" : ""} |`,
    `| Score compare (${s.scores.map(x => "`" + x + "`").join(", ")} on both sides${s.repeat > 1 ? ", " + s.repeat + " times each" : ""}) | ${c.verdict} |`,
    ...(s.guards ? [`| Held-out guards of \`${s.guards.target}\` (run after the agent stopped, never shown to it) | ${s.guards.held ? "held" : "failed"}: ${s.guards.rows.length} of ${s.guards.rows.length} |`] : []),
    ...(s.memorize ? [`| Memorization check (${s.memorize.literals} tuning literals of \`${s.memorize.source}\`) | ${s.memorize.hits ? "failed" : "clean"}: ${s.memorize.hits} in ${s.memorize.scanned} app files |`] : []),
    `| Agent | ${s.gates.agent.turns ?? "?"} turns${s.gates.agent.cost_usd != null ? ", $" + num(s.gates.agent.cost_usd) : ""} |`,
    "",
    "## Scores",
    "",
    scoresTable(c.rows),
    "",
    ...(s.guards ? ["## Held-out guards", "", guardsTable(s.guards.rows), ""] : []),
    ...(s.agent_summary ? ["## Agent summary", "", s.agent_summary.trim(), ""] : []),
    "## Brief",
    "",
    "<details><summary>Brief for " + s.id + "</summary>",
    "",
    s.brief.trim(),
    "",
    "</details>",
    "",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
    "",
  ].join("\n");
}

// ---- CLI ----

export function parseArgs(argv) {
  const o = { extraScores: [], pr: true, json: false };
  const val = (i, a) => { if (argv[i] === undefined) throw Error(a + " needs a value"); return argv[i]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--no-pr") o.pr = false;
    else if (a === "--no-slot") o.slot = false;
    else if (a === "--base") o.base = val(++i, a);
    else if (a === "--brief") o.brief = val(++i, a);
    else if (a === "--repro") o.repro = val(++i, a);
    else if (a === "--score") o.extraScores.push(val(++i, a));
    else if (a === "--port") o.port = val(++i, a);
    else if (a === "--model") o.model = val(++i, a);
    else if (a === "--max-turns") o.maxTurns = Number(val(++i, a));
    else if (a === "--timeout-min") o.timeoutMin = Number(val(++i, a));
    else if (a === "--step-timeout-min") o.stepTimeoutMin = Number(val(++i, a));
    else if (a === "--repeat") o.repeat = Number(val(++i, a));
    else if (a === "--target") o.target = val(++i, a);
    else if (a === "--min-gain") o.minGain = Number(val(++i, a));
    else if (a === "--max-budget-usd") o.maxBudgetUsd = Number(val(++i, a));
    else if (a === "--agent-cmd") o.agentCmd = resolve(val(++i, a));
    else if (a === "--guard") { o.guard = val(++i, a); if (!LABEL.test(o.guard)) throw Error("--guard takes a target id"); }
    else if (a.startsWith("--")) throw Error("Unknown option " + a);
    else if (!o.id) o.id = a;
    else throw Error("Unexpected argument " + a);
  }
  if (!o.id) throw Error("Expected a finding id");
  for (const k of ["maxTurns", "timeoutMin", "stepTimeoutMin", "repeat", "maxBudgetUsd"]) if (o[k] !== undefined && !(o[k] > 0)) throw Error(`--${k} must be a positive number`);
  return o;
}

function print(r) {
  console.log(`\nloop:fix ${r.id}: ${r.verdict.toUpperCase()} at ${r.step}${r.reason ? " (" + r.reason + ")" : ""}`);
  if (r.compare) console.log("Scores: " + Object.entries(r.compare.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", "));
  if (r.target) console.log("Target: " + r.target.rows.map(x => `${x.key} ${num(x.base)} -> ${num(x.head)}${x.improved ? " improved" : ""}`).join("; "));
  if (r.memorize) console.log(`Memorization check (${r.memorize.source}): ${r.memorize.hits} of ${r.memorize.literals} tuning literals in ${r.memorize.scanned} app files`);
  if (r.guards) console.log(`Guards (${r.guards.target}): ` + r.guards.rows.map(x => `${x.check} ${x.metric} ${num(x.base)} -> ${num(x.head)} ${x.verdict}`).join("; "));
  if (r.pr) console.log("Pull request (owner approves the merge): " + r.pr.url);
  if (r.worktree && existsSync(r.worktree)) console.log("Worktree kept for inspection: " + r.worktree);
  console.log("Logs: " + r.run_dir);
}

// ---- Supervisor: the command runs the fix in a worker it can stop and clean up after ----

export const GRACE_MS = 10000;

// Runs this file again as the worker, in its own process group, and turns every way the run can
// stop early into the same cleanup. Resolves the exit code.
export function supervise(argv, { json = false, home = loopHome(), ledger = ledgerPath(), root = REPO, graceMs = GRACE_MS,
  parent = Number(process.env.LOOP_FIX_PARENT) || 0, out = console.log, err = console.error } = {}) {
  return new Promise(done => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...argv], {
      detached: true, stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, LOOP_FIX_WORKER: "1", LOOP_FIX_SUPERVISOR: String(process.pid) },
    });
    const group = sig => { try { process.kill(-child.pid, sig); } catch { /* already gone */ } };
    let stopping = null, exited = false;
    const stop = reason => {
      if (exited) return;
      if (stopping) { group("SIGKILL"); return; } // a second signal: no more waiting
      stopping = reason;
      err(`loop:fix: ${reason}; stopping the agent and cleaning up`);
      group("SIGTERM");
      setTimeout(() => group("SIGKILL"), graceMs).unref();
    };
    const handlers = { SIGINT: () => stop("SIGINT"), SIGTERM: () => stop("SIGTERM"), SIGHUP: () => stop("SIGHUP") };
    for (const [sig, h] of Object.entries(handlers)) process.on(sig, h);
    const onCrash = e => stop("supervisor error: " + (e?.message || e));
    process.on("uncaughtException", onCrash);
    process.on("unhandledRejection", onCrash);
    // A parent such as loop:auto passes its pid: if it dies (even by SIGKILL), this run stops too.
    const watch = parent ? setInterval(() => { if (process.ppid !== parent) stop("parent process gone"); }, 1000) : null;
    watch?.unref();
    child.on("exit", (code, signal) => {
      exited = true;
      if (watch) clearInterval(watch);
      group("SIGKILL"); // stragglers in the worker's group, such as a browser a gate started
      for (const [sig, h] of Object.entries(handlers)) process.off(sig, h);
      process.off("uncaughtException", onCrash);
      process.off("unhandledRejection", onCrash);
      const run = listRuns({ home }).find(r => r.state.pid === child.pid);
      if (!run || run.summary) return done(code ?? EXIT.broken);
      const reason = stopping || (signal ? `worker killed by ${signal}` : `worker exited ${code} without a verdict`);
      let r;
      try { r = interruptRun({ runDir: run.dir, root, home, ledger, reason, force: true }); } catch (e) { err("loop:fix: cleanup failed: " + e.message); }
      const result = { id: run.state.id, run: run.state.run, verdict: "interrupted", step: run.state.step, reason, code: EXIT.interrupted,
        worktree: run.state.head_dir, run_dir: run.dir, slots_freed: r?.slots ?? [] };
      if (json) out(JSON.stringify(result, null, 2));
      else err(`loop:fix ${result.id}: INTERRUPTED at ${result.step} (${reason}). Base worktree removed, slot freed; the next start removes ${result.worktree}.`);
      done(EXIT.interrupted);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    console.error(e.message + "\nUsage: npm run loop:fix -- <finding-id> [--base origin/dev] [--repro \"npm run ...\"] [--score \"<cmd>\"] [--guard <target-id>] [--port N] [--no-pr] [--no-slot] [--json]");
    process.exit(EXIT.broken);
  }
  if (process.env.LOOP_FIX_WORKER !== "1") process.exit(await supervise(process.argv.slice(2), { json: o.json }));
  try {
    const r = runFix({ ...o, log: o.json ? () => {} : m => console.log("loop:fix " + m) });
    if (o.json) console.log(JSON.stringify(r, null, 2)); else print(r);
    process.exit(r.code);
  } catch (e) {
    console.error("loop:fix: " + e.message);
    process.exit(EXIT.broken);
  }
}
