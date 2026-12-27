// The release score gate (docs/agent-loop.md, "Release gate"). `npm run release` compares the
// candidate's stored scores with the last release's and refuses when:
//   - the last release (newest live-* tag reachable from HEAD) has no stored scores: a missing
//     baseline is never a pass. Seed it with `npm run score:seed`;
//   - the candidate lacks a required check entirely (requiredChecks below);
//   - a gated key regressed or went missing, unless the owner passes --allow-regression "<reason>".
// Only clean-tree records count. Every function takes its git runner and score loader so tests
// need no repository.
import { TOOL_METRICS } from "../bench/tool-metrics.mjs";
import { score, scoreKey } from "./contracts.mjs";
import { gitRunner, loadScores, resolveBaseline } from "./history.mjs";
import { BUDGETS, meets } from "./budgets.mjs";
import { compareScores, FAILING } from "./score-cli.mjs";
import { loadNoise } from "./noise.mjs";

// Bench metrics that say a run happened or what it cost, not how good the result was.
const PARITY_TOTALS = ["pairs_matched", "pairs_mismatched", "pairs_failed"];
const COST = new Set(["completed", "first_ms", "repeat_ms", "cold_bytes", "rss_delta_mib"]);

// The checks a release candidate must have, with bench quality for every tool.
export function requiredChecks(metrics = TOOL_METRICS) {
  const list = [
    { id: "check", check: "check", has: r => r.metric === "passed" && r.value !== null, run: "npm run check" },
    { id: "discovery", check: "discovery", has: r => r.tool === null && r.metric === "top1_rate" && r.value !== null, run: "node tests/discovery-bench.mjs --check" },
    { id: "discovery-holdout", check: "discovery", has: r => r.tool === null && r.metric === "holdout_top1_rate" && r.value !== null, run: "node tests/discovery-bench.mjs --check --holdout" },
    { id: "local-package", check: "local-package", has: r => r.metric === "checks_passed" && r.value !== null, run: "npm run verify:local-package -- --release --skip-models --perf warn" },
    // One real run of every tool on the website and in a chat panel (scripts/qa/required.mjs).
    { id: "qa-required", check: "qa-required", totals: ["passed", "failed"], has: r => r.metric === "passed" && r.value !== null, run: "QA_PORT=<port> npm run qa:required" },
    // Surface parity (docs/parity.md): the run totals gate; parity.<tool> records stay in history.
    { id: "parity", check: "parity", totals: PARITY_TOTALS, has: (r, records) => r.metric === "pairs_matched" &&
      PARITY_TOTALS.every(metric => records.some(t => t.check === "parity" &&
        t.tool === null && t.metric === metric && t.value !== null && t.run_id === r.run_id && t.at === r.at)), run: "npm run parity -- --port <port>" },
  ];
  for (const [tool, entry] of Object.entries(metrics)) {
    for (const task of entry.tasks ?? [])
      list.push({ id: "bench." + task, check: "bench." + task, tool, has: r => !COST.has(r.metric) && r.value !== null,
        run: `QA_PORT=<port> npm run bench:models -- --run ${task}` });
  }
  return list;
}

// A release runs the quick package check. A full one (it prepares the models) writes more keys under
// the same names, so comparing the two refuses an unchanged product. Records from before `run_id` said
// which it was are told apart by the keys, which a run that failed early does not have. Every record of one package run
// has the same `at`.
const splitPackageRuns = records => {
  const full = new Set(records.filter(r => r.check === "local-package" && (r.run_id === "full" || r.metric.startsWith("cache.prepare"))).map(r => r.at));
  const isFull = r => r.check === "local-package" && full.has(r.at);
  return { full: records.filter(isFull), comparable: records.filter(r => !isFull(r)) };
};
const newestOf = (runs, metric) => runs.filter(r => r.check === "local-package" && r.metric === metric)
  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

// Keys the comparison gates: the required checks' own records. Other gates are kept in history
// but do not hold a release (their runs differ in scope from one commit to the next).
// A pass count is a verdict, so the newest run replaces an earlier failed one at the same commit. The
// last release (`baseline`) counts with its newest run that passed: a later failure must not lower the bar.
// Timings and bench scores are measurements: every run counts and the comparison takes the median.
const VERDICT_CHECKS = new Set(["check", "qa-required", "parity", "local-package"]);
const isVerdict = r => VERDICT_CHECKS.has(r.check) && ["count", "bool"].includes(r.unit);
export const gated = (records, required, { baseline = false } = {}) => {
  const checks = new Set(required.map(c => c.check));
  const mine = splitPackageRuns(records).comparable.filter(r => checks.has(r.check) && r.metric !== "checks_skipped"); // scoreGate says that one
  const runOf = r => r.check + " " + r.at;
  const failed = new Set(baseline ? mine.filter(r => isVerdict(r) && r.threshold && !meets(r.value, r.threshold)).map(runOf) : []);
  const newest = new Map();
  for (const r of mine.filter(isVerdict).sort((a, b) => failed.has(runOf(b)) - failed.has(runOf(a)) || Date.parse(a.at) - Date.parse(b.at)))
    newest.set(scoreKey(r), r);
  return mine.filter(r => !isVerdict(r) || newest.get(scoreKey(r)) === r);
};

// The required checks a commit has no clean stored score for. The release gate and
// `npm run score:candidate` both ask this, so they always agree on what is missing.
export function missingRequired(head, { load = commit => loadScores(commit), metrics = TOOL_METRICS } = {}) {
  const records = splitPackageRuns(load(head).filter(r => !r.dirty)).comparable;
  return requiredChecks(metrics).filter(c => !records.some(r => r.check === c.check && c.has(r, records)));
}

// The one command that fills in whatever is missing (scripts/loop/candidate-scores.mjs).
export const CANDIDATE_COMMAND = "npm run score:candidate";

export function parseReason(reason, flag = "--allow-regression") {
  if (typeof reason !== "string" || !reason.trim()) throw Error(flag + " needs a reason in quotes.");
  if (reason.length > 300 || /[\r\n]/.test(reason)) throw Error("Keep the " + flag + " reason to one line under 300 characters.");
  return reason.trim();
}

/**
 * Compare the candidate with the last release. Returns { ok, refused, baseline, head, rows, failing,
 * missingRequired, allowed, lines }. ok is false when the release must stop.
 */
export function scoreGate({ head, git = gitRunner(), load = commit => loadScores(commit), budgets = BUDGETS, noise = loadNoise(),
  allow = null, metrics = TOOL_METRICS, baselineRef } = {}) {
  const lines = [];
  const required = requiredChecks(metrics);
  const base = resolveBaseline({ git, override: baselineRef });
  const clean = commit => load(commit).filter(r => !r.dirty);
  const baseRecords = clean(base.commit), headRecords = clean(head);
  const result = { ok: false, refused: null, baseline: base, head, rows: [], failing: [], missingRequired: [], allowed: false,
    counts: { base: baseRecords.length, head: headRecords.length }, lines };
  lines.push(`Score gate: candidate ${head.slice(0, 7)} against ${base.ref} (${base.commit.slice(0, 7)}, ${base.source}).`);

  if (base.commit === head) {
    result.refused = "same-baseline";
    lines.push("The release baseline is the candidate itself. Compare against a distinct, previously released commit.");
    return result;
  }
  result.missingRequired = missingRequired(head, { load: () => headRecords, metrics });
  if (result.missingRequired.length) {
    result.refused = "missing-required";
    lines.push(`The candidate has no stored scores for ${result.missingRequired.length} required check${result.missingRequired.length === 1 ? "" : "s"}: ${result.missingRequired.map(c => c.id).join(", ")}.`,
      `Run them all at ${head.slice(0, 7)} with one command (clean tree; it takes a heavy-job slot itself), then release again:`,
      `  ${CANDIDATE_COMMAND}`);
    if (!baseRecords.length) lines.push(`The last release ${base.ref} has no stored scores either: npm run score:seed -- --baseline --port <port>`);
    return result;
  }
  if (!baseRecords.length) {
    result.refused = "no-baseline";
    lines.push(`The last release ${base.ref} has no stored scores, so nothing shows this candidate is not worse. A missing baseline is never a pass.`,
      `Seed it in a heavy-job slot: npm run score:seed -- --baseline --port <port>`);
    return result;
  }
  // Stored noise (scripts/loop/noise.json) judges keys with one record a side, as in score compare.
  const cmp = compareScores(gated(baseRecords, required, { baseline: true }), gated(headRecords, required), { budgets, noise });
  result.rows = cmp.rows;
  result.failing = cmp.rows.filter(r => FAILING.has(r.status));
  // Only a full package run checks what the tools really make. One that failed holds the release until a newer one passes.
  const full = newestOf(splitPackageRuns(headRecords).full, "checks_failed");
  if (full?.value) result.failing.push({ ...full, status: "regressed", key: scoreKey(full), base: null, head: full.value,
    reason: "in the newest full package run; run it again: npm run verify:local-package" });
  const summary = Object.entries(cmp.counts).filter(([, n]) => n).map(([s, n]) => `${n} ${s}`).join(", ");
  lines.push(`Compared ${cmp.rows.length} keys: ${summary || "none"}.`);
  // A new tool adds steps the quick run skips, so more of them is not a regression. A step that stopped
  // running looks the same, and a new one can hide it in checks_passed. So say it.
  const [was, now] = [baseRecords, headRecords].map(records => newestOf(splitPackageRuns(records).comparable, "checks_skipped")?.value);
  if (now > was) lines.push(`Look at this: the package check skips ${now} steps, ${was} at ${base.ref}. A new tool adds some. If there is none, a step stopped running.`);
  if (!result.failing.length) { result.ok = true; return result; }
  lines.push(...result.failing.map(r => `  ${r.status}  ${r.key}  ${r.base ?? "-"} -> ${r.head ?? "-"}${r.reason ? "  (" + r.reason + ")" : ""}`));
  if (allow) {
    result.ok = result.allowed = true;
    lines.push(`Allowed by --allow-regression: ${allow}`);
    return result;
  }
  result.refused = "regressed";
  lines.push(`Release refused: ${result.failing.length} key${result.failing.length === 1 ? "" : "s"} regressed or went missing. ` +
    `Fix them, or if the owner accepts them, run again with --allow-regression "<reason>".`);
  return result;
}

// What the gate decided, as release score records: fixed labels and counts, never the reason text.
export function gateRecords(r, { git, at } = {}) {
  const base = { check: "release", ...(git && { git }), ...(at && { at }) };
  const failing = st => r.failing.filter(x => x.status === st).length;
  return [
    score({ ...base, metric: "score_gate", value: r.ok ? 1 : 0, unit: "bool", better: "higher", threshold: { op: "==", value: 1 } }),
    score({ ...base, metric: "baseline_records", value: r.counts.base, unit: "count", better: "none" }),
    score({ ...base, metric: "required_missing", value: r.missingRequired.length, unit: "count", better: "lower", threshold: { op: "<=", value: 0 } }),
    score({ ...base, metric: "compared", value: r.rows.length, unit: "count", better: "none" }),
    score({ ...base, metric: "regressed", value: failing("regressed"), unit: "count", better: "lower" }),
    score({ ...base, metric: "missing", value: failing("missing"), unit: "count", better: "lower" }),
    score({ ...base, metric: "allow_regression", value: r.allowed ? 1 : 0, unit: "bool", better: "none" }),
  ];
}
