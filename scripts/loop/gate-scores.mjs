// Every gate writes its own score records at the end of its run (docs/agent-loop.md, "Score
// sources"). GATES is the one list of gates: tests/gate-scores.test.mjs walks it and fails when a
// gate's entry point stops calling writeGateScores with its id, so adding a gate means adding it here.
//
// Records go to dist/scores/<commit>.jsonl in this checkout ($TOOLDRAWER_SCORES_DIR overrides it),
// and, with { save: true }, also to the durable store (scripts/loop/history.mjs).
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendScores, headGuard, RUN_START, score, validateScore, SCORES_DIR } from "./contracts.mjs";
import { saveFromDist, saveScores, storeDir } from "./history.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// id       what writeGateScores is called with
// entry    the file that calls writeGateScores(id, ...)
// checks   the `check` values its records may use (* matches the rest of the label)
// command  how a person runs it
export const GATES = [
  { id: "check", entry: "scripts/check.mjs", checks: ["check"], command: "npm run check" },
  { id: "check-fast", entry: "scripts/check-fast.mjs", checks: ["check-fast"], command: "npm run check:fast" },
  { id: "discovery", entry: "tests/discovery-bench.mjs", checks: ["discovery"], command: "node tests/discovery-bench.mjs --check" },
  // Every Playwright run with the QA config: the e2e families and every other browser flow.
  { id: "qa", entry: "tests/qa/score-reporter.mjs", checks: ["qa.*"], command: "npm run qa -- tests/qa/e2e-audio.spec.mjs" },
  { id: "qa-required", entry: "scripts/qa/required.mjs", checks: ["qa-required", "qa-required.*"], command: "npm run qa:required" },
  { id: "voice-qa", entry: "scripts/voice/qa.mjs", checks: ["voice-qa"], command: "npm run qa:voice -- --quick" },
  { id: "voice-gate", entry: "scripts/voice/gate.mjs", checks: ["voice-gate"], command: "npm run qa:voice:gate -- <quick> <sweep> <bench>" },
  { id: "voice-loop", entry: "scripts/voice/loop.mjs", checks: ["voice-loop"], command: "npm run qa:voice:loop" },
  { id: "fleet", entry: "scripts/fleet/run.mjs", checks: ["fleet.*"], command: "npm run qa:fleet -- <suite> <host>" },
  { id: "local-package", entry: "scripts/verify-local-package.mjs", checks: ["local-package"], command: "npm run verify:local-package" },
  { id: "mcp-perf", entry: "scripts/bench/mcp-perf.mjs", checks: ["mcp-perf"], command: "node scripts/bench/mcp-perf.mjs" },
  { id: "bench", entry: "scripts/bench/run.mjs", checks: ["bench.*", "guard.bench.*"], command: "npm run bench:models -- --run <task>" },
  { id: "release", entry: "scripts/release.mjs", checks: ["release"], command: "npm run release" },
  { id: "parity", entry: "scripts/parity/run.mjs", checks: ["parity", "parity.*"], command: "npm run parity -- --port <QA_PORT>" },
];

const matches = (pattern, check) => pattern.endsWith("*") ? check.startsWith(pattern.slice(0, -1)) && check.length > pattern.length - 1 : check === pattern;
export const gateFor = id => GATES.find(g => g.id === id) ?? null;

export const scoresDir = (env = process.env) => env.TOOLDRAWER_SCORES_DIR || join(ROOT, SCORES_DIR);

// A record for a check that failed before it could measure: value null with verdict fail, which
// `score compare` treats as a failure, never a pass.
export function failedScore(fields) {
  return validateScore({ ...score({ ...fields, value: null }), verdict: "fail" });
}

// Append a gate's records to dist/scores, skipping lines already there, and optionally save them
// to the durable store. Throws on an unknown gate or a record outside the gate's checks.
export function writeGateScores(id, records, { dir = scoresDir(), save = false, store = storeDir(), log, guard = headGuard } = {}) {
  const gate = gateFor(id);
  if (!gate) throw Error(`Unknown gate ${JSON.stringify(id)}. Add it to GATES in scripts/loop/gate-scores.mjs.`);
  for (const r of records) {
    validateScore(r);
    if (!gate.checks.some(p => matches(p, r.check))) throw Error(`Gate ${id} cannot write check ${r.check}; it writes ${gate.checks.join(", ")}.`);
  }
  // Outside a git checkout (a fleet host's unpacked archive) the commit is unknown: nothing to key on.
  const unknown = records.filter(r => /^0+$/.test(r.commit)).length;
  records = records.filter(r => !/^0+$/.test(r.commit));
  // A run that outlived its HEAD measured one tree under another's commit: mark it dirty before it
  // reaches dist/scores or the store, so it never counts as a clean measurement.
  const guarded = guard(records);
  if (guarded.moved) (log ?? console.error)(`${id}: HEAD moved from ${RUN_START.head?.slice(0, 7)} during this run; its scores are marked dirty and will not count for the release gate`);
  records = guarded.records;
  const result = { gate: id, records: records.length, added: 0, files: [], saved: null, unknown };
  const byCommit = new Map();
  for (const r of records) byCommit.set(r.commit, [...(byCommit.get(r.commit) ?? []), r]);
  for (const [commit, list] of byCommit) {
    const file = join(dir, commit + ".jsonl");
    const seen = new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
    const fresh = list.filter(r => { const line = JSON.stringify(r); return seen.has(line) ? false : (seen.add(line), true); });
    if (fresh.length) { appendScores(fresh, { dir, guard: rs => ({ records: rs, moved: false }) }); result.added += fresh.length; result.files.push(file); }
  }
  if (save) result.saved = saveScores(records, { store });
  if (unknown) log?.(`${id}: ${unknown} score${unknown === 1 ? "" : "s"} without a known commit not written`);
  log?.(`${id}: ${records.length} score${records.length === 1 ? "" : "s"}` +
    (result.files.length ? ` in ${result.files.join(", ")}` : " (already stored)") + (save ? `; ${result.saved.added} new in ${store}` : ""));
  return result;
}

// Save everything dist/scores holds for one commit to the durable store (what `npm run check` does
// when it finishes, and what release does before tagging).
export const saveCommit = (commit, { dir = scoresDir(), store = storeDir() } = {}) => saveFromDist(commit, { dist: dir, store });

// Run named steps in order and score each one. A step that throws is a fail; the steps after it
// are skip (value null), never pass. `records()` gives:
//   step.<name>.passed       bool, == 1; null (skip) when not reached
//   step.<name>.duration_ms  ms, better none (machines differ; budgets judge timings elsewhere)
//   passed, failed, skipped  counts over all steps; failed <= 0
//   duration_ms              the whole run
export function stepRunner(check, names, { clock = Date.now, git, at } = {}) {
  const started = clock(), results = new Map();
  if (new Set(names).size !== names.length) throw Error("Step names must be unique");
  const base = { check, ...(git && { git }), ...(at && { at }) };
  return {
    async step(name, fn) {
      if (!names.includes(name)) throw Error(`Unknown step ${name}`);
      const t = clock();
      try { await fn(); results.set(name, { ok: true, ms: clock() - t }); }
      catch (e) { results.set(name, { ok: false, ms: clock() - t }); throw e; }
    },
    results,
    records() {
      const out = [];
      let passed = 0, failed = 0, skipped = 0;
      for (const name of names) {
        const r = results.get(name);
        if (!r) skipped++; else if (r.ok) passed++; else failed++;
        out.push(score({ ...base, metric: `step.${name}.passed`, value: r ? (r.ok ? 1 : 0) : null, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } }));
        out.push(score({ ...base, metric: `step.${name}.duration_ms`, value: r ? r.ms : null, unit: "ms", better: "none" }));
      }
      const n = names.length;
      out.push(score({ ...base, metric: "passed", value: passed, unit: "count", better: "higher", n, threshold: { op: ">=", value: n } }));
      out.push(score({ ...base, metric: "failed", value: failed, unit: "count", better: "lower", n, threshold: { op: "<=", value: 0 } }));
      out.push(score({ ...base, metric: "skipped", value: skipped, unit: "count", better: "lower", n }));
      out.push(score({ ...base, metric: "duration_ms", value: clock() - started, unit: "ms", better: "none" }));
      return out;
    },
  };
}
