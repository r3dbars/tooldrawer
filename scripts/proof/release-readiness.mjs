// Read-only release readiness summary for an exact commit: reads the existing release score
// store and stored proof records using existing helpers, and prints a short human or JSON
// summary of passed, failed, missing, stale and skipped checks without writing any scores.
//
// Usage: node scripts/proof/release-readiness.mjs [options]
//
//   --commit <ref>         Exact commit to evaluate (default: HEAD)
//   --baseline <ref>       Baseline commit or release tag for score comparison
//   --max-age-days <N>     Maximum age in days before a passing check is stale (default: 7)
//   --now <iso>            Reference ISO timestamp for staleness checks (default: current time)
//   --store <dir>          Durable score store directory (default: $TOOLDRAWER_LOOP_HOME/scores)
//   --dist <dir>           Checkout scores directory (default: dist/scores)
//   --proofs-dir <dir>     Stored proof reports directory (default: $TOOLDRAWER_LOOP_HOME/proofs)
//   --require-mutations    Require fresh caught mutation runs for every proof
//   --json                 Print the JSON summary only
//   --both                 Print the short human summary followed by the JSON summary
//   --help                 Print this help and exit 0
//
// Companion: scripts/proof/output-audit.mjs audits parity output file contents; this script
// checks stored release score records (including parity totals) and end-to-end proof receipts.
//
// Exit status: 0 ready (all checks passed, none failed/missing/stale/skipped), 1 not ready, 2 bad input.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isMain, readArgs, usageText } from "../args.mjs";
import { PENDING, TOOL_METRICS } from "../bench/tool-metrics.mjs";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { BUDGETS, budgetFor } from "../loop/budgets.mjs";
import { scoreKey } from "../loop/contracts.mjs";
import { scoresDir } from "../loop/gate-scores.mjs";
import { gitRunner, loadScores, loopHome, storeDir } from "../loop/history.mjs";
import { coveredByFull } from "../loop/package-coverage.mjs";
import { loadNoise } from "../loop/noise.mjs";
import { gated, requiredChecks, scoreGate } from "../loop/release-scores.mjs";
import { compareScores, FAILING, groupScores, headFailures } from "../loop/score-cli.mjs";
import { hostOf } from "./page.mjs";
import { loadProofs } from "./run.mjs";

const PROOF_JSON = /^\d{4}-\d{2}-\d{2}T\d{6}Z(-[a-z0-9-]+)?\.json$/;

const DAY_MS = 86_400_000;
const SHA40 = /^[0-9a-f]{40}$/;
export const STATUS_ORDER = ["failed", "stale", "skipped", "missing", "passed"];
export const COMPANION_OUTPUT_AUDIT = "scripts/proof/output-audit.mjs";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const FLAGS = {
  commit: { type: "string" },
  baseline: { type: "string" },
  "max-age-days": { type: "string" },
  now: { type: "string" },
  store: { type: "string" },
  dist: { type: "string" },
  "proofs-dir": { type: "string" },
  "require-mutations": { type: "boolean" },
  json: { type: "boolean" },
  both: { type: "boolean" },
};

const roundDays = ms => Math.round((ms / DAY_MS) * 10) / 10;
const shortSha = sha => (sha ? sha.slice(0, 7) : "unknown");

function parseIsoMs(iso) {
  if (typeof iso !== "string") return NaN;
  return Date.parse(iso);
}

// Wrap a git runner so HEAD-relative baseline lookups resolve against `targetCommit` instead of
// whatever HEAD happens to be checked out when --commit points to another commit.
function gitAt(git, targetCommit) {
  return (...args) => {
    if (args[0] === "rev-parse" && args[1] === "HEAD") return targetCommit;
    if (args[0] === "tag" || args[0] === "merge-base") {
      return git(...args.map(a => (a === "HEAD" ? targetCommit : a)));
    }
    return git(...args);
  };
}

function resolveCommit(ref, git) {
  const wanted = ref ?? "HEAD";
  let sha = "";
  try {
    sha = git("rev-parse", "--verify", "--quiet", wanted + "^{commit}");
  } catch {
    throw Error(`Unknown commit ${wanted}: not a commit or ref in this checkout.`);
  }
  if (!SHA40.test(sha)) {
    throw Error(`Commit ${wanted} resolved to ${JSON.stringify(sha)}, expected a full 40-character SHA.`);
  }
  return sha;
}

// Match the local-package split used by scripts/loop/release-scores.mjs so full runs
// (with cache.prepare*) never collide with comparable quick --skip-models runs.
function splitPackageRuns(records) {
  const fullAt = new Set(
    records
      .filter(r => r.check === "local-package" && (r.run_id === "full" || r.metric.startsWith("cache.prepare")))
      .map(r => r.at),
  );
  const isFull = r => r.check === "local-package" && fullAt.has(r.at);
  return { full: records.filter(isFull), comparable: records.filter(r => !isFull(r)) };
}

function newestAt(records) {
  let best = null;
  let bestMs = -Infinity;
  for (const r of records) {
    const ms = parseIsoMs(r.at);
    if (!Number.isNaN(ms) && ms >= bestMs) {
      bestMs = ms;
      best = r.at;
    }
  }
  return best;
}

function recordsForRequired(req, records) {
  if (req.id === "discovery") {
    return records.filter(r => r.check === "discovery" && r.tool === null && !r.metric.startsWith("holdout"));
  }
  if (req.id === "discovery-holdout") {
    return records.filter(r => r.check === "discovery" && r.tool === null && r.metric.startsWith("holdout"));
  }
  return records.filter(r => r.check === req.check);
}

function belongsToRequired(req, row) {
  if (req.id === "discovery") return row.check === "discovery" && !row.metric.startsWith("holdout");
  if (req.id === "discovery-holdout") return row.check === "discovery" && row.metric.startsWith("holdout");
  return row.check === req.check;
}

function newestMetricValue(records, metric) {
  const list = records.filter(r => r.metric === metric).sort((a, b) => parseIsoMs(b.at) - parseIsoMs(a.at));
  return list[0] ?? null;
}

// Newest record per (check, tool, metric, host/os), tolerant of millisecond jitter within a run.
function latestByKey(records) {
  const map = new Map();
  for (const r of records) {
    const key = scoreKey(r);
    const prev = map.get(key);
    if (!prev || parseIsoMs(r.at) >= parseIsoMs(prev.at)) map.set(key, r);
  }
  return [...map.values()];
}

function inspectFreshness(at, nowMs, maxAgeMs) {
  const ms = parseIsoMs(at);
  if (Number.isNaN(ms)) return { age_days: null, stale: true };
  const ageMs = nowMs - ms;
  return { age_days: roundDays(ageMs), stale: ageMs < 0 || ageMs > maxAgeMs };
}

function evaluateScoreCheck(req, {
  head,
  headRecords,
  dirtyHeadRecords,
  gateFailing,
  budgets,
  nowMs,
  maxAgeDays,
  maxAgeMs,
}) {
  const split = splitPackageRuns(headRecords);
  const pool = req.check === "local-package" ? split.comparable : headRecords;
  const mine = recordsForRequired(req, pool);
  const fullPkg = req.check === "local-package" ? split.full : [];
  const dirtyMine = recordsForRequired(req, dirtyHeadRecords);
  const measured = mine.filter(r => req.has(r, pool));

  const item = {
    id: `score:${req.id}`,
    kind: "score",
    name: req.id,
    status: "missing",
    commit: null,
    at: null,
    age_days: null,
    stale: false,
    skipped_steps: 0,
    skipped_items: [],
    dirty_only: false,
    other_commit: null,
    detail: "",
    run: req.run,
  };

  if (!measured.length) {
    const failedOnly = mine.filter(r => r.verdict === "fail");
    const skippedOnly = mine.filter(r => r.verdict === "skip");
    if (failedOnly.length) {
      const at = newestAt(failedOnly);
      const fresh = inspectFreshness(at, nowMs, maxAgeMs);
      Object.assign(item, {
        status: "failed",
        commit: head,
        at,
        age_days: fresh.age_days,
        stale: fresh.stale,
        detail: `failed without a measured value (${failedOnly.map(r => r.metric).slice(0, 3).join(", ")})`,
      });
      return { item, subcheckSkip: null };
    }
    if (skippedOnly.length) {
      const at = newestAt(skippedOnly);
      const fresh = inspectFreshness(at, nowMs, maxAgeMs);
      const skippedNames = [...new Set(skippedOnly.map(r => r.metric))].sort();
      Object.assign(item, {
        status: "skipped",
        commit: head,
        at,
        age_days: fresh.age_days,
        stale: fresh.stale,
        skipped_steps: skippedNames.length,
        skipped_items: skippedNames,
        detail: `only skipped records at ${shortSha(head)} (${skippedNames.slice(0, 3).join(", ")})`,
      });
      return { item, subcheckSkip: null };
    }
    if (dirtyMine.length) {
      item.dirty_only = true;
      item.detail = `only dirty-tree score records at ${shortSha(head)}`;
    } else {
      item.detail = `no clean score at ${shortSha(head)}`;
    }
    return { item, subcheckSkip: null };
  }

  const gatedMine = gated(pool, [req]);
  const relevantGated = recordsForRequired(req, gatedMine);
  // A partial rerun cannot refresh a different metric left over from an old run.
  const latest = latestByKey(relevantGated);
  const at = latest.find(r => inspectFreshness(r.at, nowMs, maxAgeMs).stale)?.at ?? newestAt(measured);
  const fresh = inspectFreshness(at, nowMs, maxAgeMs);
  item.commit = head;
  item.at = at;
  item.age_days = fresh.age_days;
  item.stale = fresh.stale;

  // Evaluate candidate's own thresholds and budgets even when baseline is absent.
  const ownFailures = [];
  for (const g of groupScores(relevantGated).values()) {
    const budget = budgetFor(g, budgets, "compare");
    const reasons = headFailures(g, budget);
    if (reasons.length) ownFailures.push(`${g.metric}: ${reasons.join("; ")}`);
  }

  // Gate regressions or missing keys against baseline for this check.
  const regressions = gateFailing
    .filter(r => belongsToRequired(req, r))
    .map(r => `${r.status} ${r.metric}${r.reason ? ` (${r.reason})` : ""}`);

  // Newest full local-package run failure (matches release-scores.mjs).
  if (req.check === "local-package") {
    const fullFailed = newestMetricValue(fullPkg, "checks_failed");
    if (fullFailed?.value > 0 && !regressions.some(s => s.includes("checks_failed"))) {
      ownFailures.push(`full run checks_failed=${fullFailed.value}`);
    }
  }

  // Inspect skipped sub-steps in the newest run accurately.
  let skippedSteps = 0;
  let skippedItems = [];
  let subcheckSkip = null;

  if (req.check === "local-package") {
    // Both variants emit their totals together. Never borrow a zero from another run.
    const quickAt = newestAt(mine);
    const fullAt = newestAt(fullPkg);
    const quick = mine.filter(r => r.at === quickAt);
    const full = fullPkg.filter(r => r.at === fullAt);
    const totals = ["checks_skipped", "checks_failed", "checks_passed"];
    if (totals.some(metric => !quick.some(r => r.metric === metric && r.value !== null))) {
      ownFailures.push("incomplete quick package totals");
    }
    const covered = !fresh.stale && !inspectFreshness(fullAt, nowMs, maxAgeMs).stale &&
      coveredByFull(quick, full);
    for (const [label, run] of [["quick", quick], ["full", full]]) {
      if (run.some(r => r.verdict === "fail")) ownFailures.push(label + " package run reported failure");
      if (label === "quick" && covered) {
        item.covered_steps = run.find(r => r.metric === "checks_skipped").value;
        item.covered_by = fullAt;
        continue;
      }
      const skipped = Math.max(run.find(r => r.metric === "checks_skipped")?.value ?? 0,
        run.filter(r => r.verdict === "skip").length);
      if (skipped > 0) {
        skippedSteps += skipped;
        skippedItems.push(label + " run skipped " + skipped);
      }
    }
    if (skippedSteps) {
      subcheckSkip = { id: item.id, count: skippedSteps, note: skippedItems.join(", "), items: skippedItems };
    }
  } else {
    const latestRun = latestByKey(mine);
    const parityTools = req.check === "parity"
      ? latestByKey(headRecords.filter(r => r.check.startsWith("parity.")))
      : [];
    const runRecords = [...latestRun, ...parityTools];
    const skipMetric = newestMetricValue(latestRun, "skipped");
    const skippedRecs = runRecords.filter(r => r.verdict === "skip");
    skippedItems = [...new Set(skippedRecs.map(r => (r.check === req.check ? r.metric : `${r.check}:${r.metric}`)))].sort();
    skippedSteps = Math.max(skipMetric?.value ?? 0, skippedItems.length);
    if (skippedSteps > 0) {
      subcheckSkip = {
        id: item.id,
        count: skippedSteps,
        note: `${skippedSteps} skipped step${skippedSteps === 1 ? "" : "s"} in newest ${req.id} run`,
        items: skippedItems,
      };
    }
    if (req.check === "parity") {
      const toolFails = parityTools.filter(r => r.verdict === "fail");
      if (toolFails.length) ownFailures.push(`${toolFails.length} parity tool metric(s) failed`);
    }
  }

  item.skipped_steps = skippedSteps;
  item.skipped_items = skippedItems;

  const allFailures = [...new Set([...regressions, ...ownFailures])];
  if (allFailures.length) {
    item.status = "failed";
    item.detail = allFailures.slice(0, 3).join("; ") + (allFailures.length > 3 ? ` (+${allFailures.length - 3} more)` : "");
    return { item, subcheckSkip };
  }

  if (skippedSteps > 0) {
    item.status = "skipped";
    item.detail = `${skippedSteps} skipped step${skippedSteps === 1 ? "" : "s"} at ${shortSha(head)} (skips do not count as pass)`;
    return { item, subcheckSkip };
  }

  if (fresh.stale) {
    item.status = "stale";
    item.detail = `pass outside freshness window (age ${fresh.age_days ?? "?"}d, limit ${maxAgeDays}d) at ${shortSha(head)}`;
    return { item, subcheckSkip };
  }

  item.status = "passed";
  item.detail = `passed cleanly (${fresh.age_days}d)`;
  if (item.covered_steps) item.detail += `, ${item.covered_steps} quick omissions covered by full run at ${item.covered_by}`;
  return { item, subcheckSkip };
}

export function readProofStore(dir) {
  if (!dir || !existsSync(dir)) return { reports: [], unreadable: [], missing_dir: true };
  const unreadable = [];
  const reports = [];
  for (const f of readdirSync(dir).filter(f => PROOF_JSON.test(f)).sort()) {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (r?.v !== 1 || !Array.isArray(r.proofs)) {
        unreadable.push({ file: f, reason: "not a v1 proof report" });
        continue;
      }
      reports.push(r);
    } catch (e) {
      unreadable.push({ file: f, reason: e.message });
    }
  }
  return { reports, unreadable, missing_dir: false };
}

export function liveCatalogStatus({
  liveTools,
  metrics,
  pending = [],
  root = ROOT,
  fileExists = existsSync,
} = {}) {
  const liveIds = (liveTools ?? []).map(t => (typeof t === "string" ? t : t.id));
  const metricIds = Object.keys(metrics ?? {});
  const pendingSet = new Set(pending);
  const missing_metrics = liveIds.filter(id => !Object.hasOwn(metrics, id) && !pendingSet.has(id)).sort();
  const retired_metrics = metricIds.filter(id => !liveIds.includes(id)).sort();
  const pending_live = liveIds.filter(id => pendingSet.has(id)).sort();
  const missing_references = [];
  for (const id of liveIds) {
    const entry = metrics?.[id];
    if (!entry) continue;
    const ref = entry.reference;
    if (!ref) {
      missing_references.push({ tool: id, path: null });
      continue;
    }
    if (!fileExists(ref) && !fileExists(join(root, ref))) missing_references.push({ tool: id, path: ref });
  }
  const ok = missing_metrics.length === 0
    && retired_metrics.length === 0
    && pending_live.length === 0
    && missing_references.length === 0;
  return { live: liveIds, missing_metrics, retired_metrics, pending_live, missing_references, ok };
}

export function toolReadiness(liveIds, checks, metrics = TOOL_METRICS) {
  const byId = new Map(checks.map(c => [c.id, c]));
  return liveIds.map(id => {
    const entry = metrics[id];
    const bench = (entry?.tasks ?? []).map(task => byId.get("score:bench." + task)).filter(Boolean);
    const statuses = bench.map(c => c.status);
    const worst = STATUS_ORDER.find(s => statuses.includes(s)) ?? "missing";
    const blocking = [
      ...(!entry ? [`no TOOL_METRICS entry for ${id}`] : []),
      ...bench.filter(c => c.status !== "passed").map(c => `${c.id}: ${c.detail}`),
    ];
    return {
      id,
      status: worst,
      bench: bench.map(c => ({ id: c.id, status: c.status, detail: c.detail })),
      blocking,
    };
  });
}

function proofChecksValid(row) {
  return row.verdict === "pass"
    && !row.error
    && Array.isArray(row.checks)
    && row.checks.length > 0
    && row.checks.every(c => c && c.pass === true);
}

function evaluateProofCheck(proofDef, {
  head,
  exactCleanReports,
  exactDirtyReports,
  otherCommitReports,
  nowMs,
  maxAgeDays,
  maxAgeMs,
  requireMutations,
}) {
  const id = proofDef.id;
  const item = {
    id: `proof:${id}`,
    kind: "proof",
    name: id,
    title: proofDef.title ?? id,
    needs: proofDef.needs ?? [],
    status: "missing",
    commit: null,
    at: null,
    age_days: null,
    stale: false,
    skipped_steps: 0,
    skipped_items: [],
    dirty_only: false,
    other_commit: null,
    host: null,
    mutations: null,
    detail: "",
    run: `npm run proof -- --only ${id}`,
  };

  let lastRun = null;
  let lastMutate = null;
  let skippedStamp = null;

  for (const r of exactCleanReports) {
    const row = r.proofs.find(p => p.id === id);
    const at = r.finished_at || r.started_at;
    const host = hostOf(r);
    if (row) {
      if (row.verdict !== "not_run" && r.mode !== "mutate-only") {
        lastRun = { row, at, stamp: r.stamp, host };
      }
      if (Array.isArray(row.mutations) && row.mutations.length) {
        lastMutate = { mutations: row.mutations, at, stamp: r.stamp, host };
      }
    } else if (Array.isArray(r.skipped) && r.skipped.includes(id)) {
      skippedStamp = { stamp: r.stamp, at, host };
    }
  }

  // Track latest clean run on another SHA (for wrong-SHA diagnosis, NEVER counted as pass).
  let otherLatest = null;
  for (const r of otherCommitReports) {
    if (r.dirty) continue;
    const row = r.proofs.find(p => p.id === id && (p.verdict === "pass" || p.verdict === "fail"));
    if (row) otherLatest = { commit: r.commit, at: r.finished_at || r.started_at, verdict: row.verdict, host: hostOf(r) };
  }

  const hadDirty = exactDirtyReports.some(r => r.proofs.some(p => p.id === id && (p.verdict === "pass" || p.verdict === "fail")));

  if (lastMutate) {
    const caught = lastMutate.mutations.filter(m => m.caught === true).length;
    const total = lastMutate.mutations.length;
    const fresh = inspectFreshness(lastMutate.at, nowMs, maxAgeMs);
    item.mutations = { caught, total, at: lastMutate.at, age_days: fresh.age_days, stale: fresh.stale, host: lastMutate.host };
  }

  if (!lastRun) {
    if (lastMutate && lastMutate.mutations.some(m => m.caught !== true)) {
      const fresh = inspectFreshness(lastMutate.at, nowMs, maxAgeMs);
      Object.assign(item, {
        status: "failed",
        commit: head,
        at: lastMutate.at,
        age_days: fresh.age_days,
        stale: fresh.stale,
        host: lastMutate.host,
        detail: `mutation check failed (${item.mutations.caught}/${item.mutations.total} caught) and no clean proof run at ${shortSha(head)}`,
      });
      return item;
    }
    if (otherLatest) item.other_commit = otherLatest;
    if (skippedStamp) {
      const fresh = inspectFreshness(skippedStamp.at, nowMs, maxAgeMs);
      Object.assign(item, {
        status: "skipped",
        commit: head,
        at: skippedStamp.at,
        age_days: fresh.age_days,
        stale: fresh.stale,
        skipped_steps: 1,
        skipped_items: [id],
        host: skippedStamp.host,
        detail: `skipped in partial proof run ${skippedStamp.stamp} at ${shortSha(head)}`
          + (otherLatest ? ` (latest ${otherLatest.verdict} was at ${shortSha(otherLatest.commit)})` : ""),
      });
      return item;
    }
    if (hadDirty) {
      item.dirty_only = true;
      item.detail = `only dirty-tree proof run at ${shortSha(head)}`;
    } else if (otherLatest) {
      item.detail = `no proof run at ${shortSha(head)} (latest ${otherLatest.verdict} was at ${shortSha(otherLatest.commit)})`;
    } else {
      item.detail = `no proof run at ${shortSha(head)}`;
    }
    return item;
  }

  const fresh = inspectFreshness(lastRun.at, nowMs, maxAgeMs);
  item.commit = head;
  item.at = lastRun.at;
  item.age_days = fresh.age_days;
  item.stale = fresh.stale;
  item.host = lastRun.host;

  const checks = Array.isArray(lastRun.row.checks) ? lastRun.row.checks : [];
  const passedChecks = checks.filter(c => c?.pass === true).length;
  const totalChecks = checks.length;
  const validPass = proofChecksValid(lastRun.row);

  if (!validPass) {
    item.status = "failed";
    item.detail = lastRun.row.error
      ? `proof error: ${lastRun.row.error}`
      : totalChecks === 0
        ? "proof reported pass with zero checks (stub rejected)"
        : `${passedChecks}/${totalChecks} checks passed`;
    return item;
  }

  if (lastMutate && lastMutate.mutations.some(m => m.caught !== true)) {
    item.status = "failed";
    item.detail = `mutations uncaught (${item.mutations.caught}/${item.mutations.total}) at ${shortSha(head)}`;
    return item;
  }

  if (fresh.stale) {
    item.status = "stale";
    item.detail = `pass outside freshness window (age ${fresh.age_days ?? "?"}d, limit ${maxAgeDays}d; ${passedChecks}/${totalChecks} checks)`;
    return item;
  }

  if (requireMutations) {
    if (!lastMutate) {
      item.status = "missing";
      item.detail = `passed ${passedChecks}/${totalChecks} checks, but required mutation run is missing at ${shortSha(head)}`;
      return item;
    }
    if (item.mutations.stale) {
      item.status = "stale";
      item.detail = `mutation run is stale (${item.mutations.age_days ?? "?"}d > ${maxAgeDays}d)`;
      return item;
    }
  }

  item.status = "passed";
  item.detail = `${passedChecks}/${totalChecks} checks on ${lastRun.host} (${fresh.age_days}d)`
    + (item.mutations ? `, mutations ${item.mutations.caught}/${item.mutations.total}` : "");
  return item;
}

/**
 * Assess release readiness for an exact commit from the score store and proof reports.
 * Strictly read-only: never writes scores, reports, or files.
 */
export async function assessReleaseReadiness({
  commit = "HEAD",
  baselineRef,
  maxAgeDays = 7,
  now = new Date().toISOString(),
  store = storeDir(),
  dist = scoresDir(),
  proofsDir = join(loopHome(), "proofs"),
  requireMutations = false,
  git = gitRunner(ROOT),
  load = c => loadScores(c, { dist, store }),
  reports,
  proofs,
  metrics = TOOL_METRICS,
  pending = PENDING,
  liveTools,
  fileExists = existsSync,
  root = ROOT,
  budgets = BUDGETS,
  noise = loadNoise(),
} = {}) {
  if (!(typeof maxAgeDays === "number" && Number.isFinite(maxAgeDays) && maxAgeDays > 0)) {
    throw Error("--max-age-days needs a positive number.");
  }
  const nowMs = parseIsoMs(now);
  if (Number.isNaN(nowMs)) throw Error(`Invalid --now timestamp: ${now}`);
  const maxAgeMs = maxAgeDays * DAY_MS;

  const head = resolveCommit(commit, git);
  const scopedGit = gitAt(git, head);

  // Load candidate scores and enforce exact SHA + clean-tree filtering.
  const rawHead = load(head);
  const wrongCommitHead = rawHead.filter(r => r.commit !== head);
  const exactHead = rawHead.filter(r => r.commit === head);
  const dirtyHead = exactHead.filter(r => r.dirty);
  const cleanHead = exactHead.filter(r => !r.dirty);

  let wrongCommitBase = 0;
  let dirtyBase = 0;
  const exactCleanBaseCache = new Map();
  const loadExactClean = c => {
    if (c === head) return cleanHead;
    if (exactCleanBaseCache.has(c)) return exactCleanBaseCache.get(c);
    const raw = load(c);
    wrongCommitBase += raw.filter(r => r.commit !== c).length;
    const exact = raw.filter(r => r.commit === c);
    dirtyBase += exact.filter(r => r.dirty).length;
    const clean = exact.filter(r => !r.dirty);
    exactCleanBaseCache.set(c, clean);
    return clean;
  };

  let gate;
  let baselineError = null;
  try {
    gate = scoreGate({
      head,
      git: scopedGit,
      load: loadExactClean,
      budgets,
      noise,
      metrics,
      baselineRef,
    });
  } catch (e) {
    if (!/^(No baseline:|Unknown baseline )/.test(e.message)) throw e;
    baselineError = e.message;
    gate = {
      ok: false,
      refused: "no-baseline",
      baseline: null,
      head,
      rows: [],
      failing: [],
      missingRequired: [],
      allowed: false,
      counts: { base: 0, head: cleanHead.length },
      lines: [e.message],
    };
  }

  const required = requiredChecks(metrics);
  const baseRecords = gate.baseline ? loadExactClean(gate.baseline.commit) : [];

  // Even if one required check is missing (so scoreGate returned early), still compare the
  // checks that ARE present against the baseline so regressions are reported alongside missing checks.
  let gateFailing = [...gate.failing];
  if (gate.refused === "missing-required" && baseRecords.length && cleanHead.length) {
    const presentIds = new Set(required.filter(c => !gate.missingRequired.some(m => m.id === c.id)).map(c => c.id));
    const presentReq = required.filter(c => presentIds.has(c.id));
    if (presentReq.length) {
      const partialCmp = compareScores(
        gated(baseRecords, presentReq, { baseline: true }),
        gated(cleanHead, presentReq),
        { budgets, noise },
      );
      gateFailing = partialCmp.rows.filter(r => FAILING.has(r.status));
    }
  }

  const checks = [];
  const skippedSubchecks = [];

  // 1. Baseline gate item
  const baselineItem = {
    id: "gate:baseline",
    kind: "gate",
    name: "baseline",
    status: baseRecords.length > 0 ? "passed" : "missing",
    commit: gate.baseline?.commit ?? null,
    at: baseRecords.length > 0 ? newestAt(baseRecords) : null,
    age_days: baseRecords.length > 0 ? inspectFreshness(newestAt(baseRecords), nowMs, maxAgeMs).age_days : null,
    stale: false,
    skipped_steps: 0,
    skipped_items: [],
    dirty_only: baseRecords.length === 0 && dirtyBase > 0,
    other_commit: null,
    detail: baseRecords.length > 0
      ? `${gate.baseline.ref} (${shortSha(gate.baseline.commit)}, ${baseRecords.length} clean records)`
      : baselineError
        ? baselineError
        : `no clean baseline scores for ${gate.baseline?.ref ?? "last release"} (${shortSha(gate.baseline?.commit)})`,
    run: "npm run score:seed -- --baseline --port <port>",
  };
  checks.push(baselineItem);

  // 2. Required release score checks
  for (const req of required) {
    const { item, subcheckSkip } = evaluateScoreCheck(req, {
      head,
      headRecords: cleanHead,
      dirtyHeadRecords: dirtyHead,
      gateFailing,
      budgets,
      nowMs,
      maxAgeDays,
      maxAgeMs,
    });
    checks.push(item);
    if (subcheckSkip) skippedSubchecks.push(subcheckSkip);
  }

  // 3. Stored proof records for exact commit
  const knownProofs = proofs ?? (await loadProofs());
  let unreadableProofs = [];
  let allReports = reports;
  if (!allReports) {
    const storeReports = readProofStore(proofsDir);
    allReports = storeReports.reports;
    unreadableProofs = storeReports.unreadable;
  }
  const exactCleanReports = allReports.filter(r => r.commit === head && r.dirty === false);
  const exactDirtyReports = allReports.filter(r => r.commit === head && r.dirty === true);
  const otherCommitReports = allReports.filter(r => r.commit !== head);

  if (!knownProofs.length) throw Error("No proof definitions found.");
  const proofList = [...knownProofs];
  const seenProofIds = new Set(proofList.map(p => p.id));
  for (const r of exactCleanReports) {
    for (const p of r.proofs) {
      if (!seenProofIds.has(p.id)) {
        seenProofIds.add(p.id);
        proofList.push({ id: p.id, title: p.title ?? p.id, needs: p.needs ?? [] });
      }
    }
  }

  for (const proofDef of proofList) {
    checks.push(
      evaluateProofCheck(proofDef, {
        head,
        exactCleanReports,
        exactDirtyReports,
        otherCommitReports,
        nowMs,
        maxAgeDays,
        maxAgeMs,
        requireMutations,
      }),
    );
  }

  checks.sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.id.localeCompare(b.id));

  const counts = {
    total: checks.length,
    passed: checks.filter(c => c.status === "passed").length,
    failed: checks.filter(c => c.status === "failed").length,
    missing: checks.filter(c => c.status === "missing").length,
    stale: checks.filter(c => c.status === "stale").length,
    skipped: checks.filter(c => c.status === "skipped").length,
  };

  const liveIds = (liveTools ?? TOOL_REGISTRY.map(t => t.id));
  const catalog = liveCatalogStatus({
    liveTools: liveIds,
    metrics,
    pending,
    root,
    fileExists,
  });
  catalog.unreadable_proofs = unreadableProofs;
  if (unreadableProofs.length) catalog.ok = false;

  const tools = toolReadiness(liveIds, checks, metrics);
  const catalogBlocksReady = catalog.ok !== true;

  const ready = counts.total > 0
    && counts.failed === 0
    && counts.missing === 0
    && counts.stale === 0
    && counts.skipped === 0
    && gate.ok === true
    && !catalogBlocksReady;

  return {
    v: 1,
    commit: head,
    evaluated_at: new Date(nowMs).toISOString(),
    max_age_days: maxAgeDays,
    ready,
    verdict: ready ? "ready" : "not_ready",
    catalog,
    tools,
    baseline: gate.baseline ? {
      ref: gate.baseline.ref,
      commit: gate.baseline.commit,
      source: gate.baseline.source,
      clean_records: baseRecords.length,
    } : null,
    score_gate: {
      ok: gate.ok,
      refused: gate.refused,
      compared: gate.rows.length,
      failing: gateFailing.length,
      missing_required: gate.missingRequired.map(c => c.id),
    },
    counts,
    skipped_subchecks: skippedSubchecks,
    rejected: {
      wrong_commit_scores: wrongCommitHead.length + wrongCommitBase,
      dirty_scores: dirtyHead.length + dirtyBase,
      dirty_proof_reports: exactDirtyReports.length,
      other_commit_proof_reports: otherCommitReports.length,
      unreadable_proof_reports: unreadableProofs.length,
    },
    scope: {
      read_only: true,
      writes_scores: false,
      covers: ["release-scores", "score-gate", "proof-records"],
      companion_parity_content_audit: COMPANION_OUTPUT_AUDIT,
    },
    checks,
  };
}

export function formatHuman(report) {
  const baseLabel = report.baseline
    ? `${report.baseline.ref} ${shortSha(report.baseline.commit)}`
    : "none";
  const lines = [
    `Release readiness: ${report.ready ? "READY" : "NOT READY"}  (commit ${report.commit}, baseline ${baseLabel}, max age ${report.max_age_days}d)`,
    `Summary: ${report.counts.passed} passed, ${report.counts.failed} failed, ${report.counts.missing} missing, ${report.counts.stale} stale, ${report.counts.skipped} skipped (${report.counts.total} total)`,
    `Score gate: ${report.score_gate.ok ? `ok (compared ${report.score_gate.compared} keys)` : `refused (${report.score_gate.refused ?? "failed"})`}`,
  ];

  const catalog = report.catalog;
  if (catalog) {
    const catBits = [];
    if (catalog.missing_metrics?.length) catBits.push(`metrics missing for ${catalog.missing_metrics.join(", ")}`);
    if (catalog.retired_metrics?.length) catBits.push(`stale TOOL_METRICS: ${catalog.retired_metrics.join(", ")}`);
    if (catalog.pending_live?.length) catBits.push(`PENDING (no bench gate): ${catalog.pending_live.join(", ")}`);
    if (catalog.missing_references?.length) {
      catBits.push(`missing benchmark files: ${catalog.missing_references.map(r => `${r.tool} (${r.path ?? "no reference"})`).join(", ")}`);
    }
    if (catalog.unreadable_proofs?.length) {
      catBits.push(`unreadable proof receipts: ${catalog.unreadable_proofs.map(u => `${u.file} (${u.reason})`).join(", ")}`);
    }
    if (catBits.length) {
      lines.push("Catalog blockers:");
      for (const bit of catBits) lines.push(`  ${bit}`);
    } else if (catalog.live?.length) {
      lines.push(`Catalog: ${catalog.live.length} live tools, metrics and references present.`);
    }
  }

  if (report.tools?.length) {
    lines.push("", "| Tool | Bench | Blocking |", "| --- | --- | --- |");
    for (const t of report.tools) {
      lines.push(`| ${t.id} | ${t.status} | ${t.blocking.length ? t.blocking.join("; ") : ""} |`);
    }
    lines.push("");
  }

  const attention = report.checks.filter(c => c.status !== "passed");
  if (!attention.length && catalog?.ok !== false) {
    lines.push(`All ${report.counts.passed} checks passed cleanly within ${report.max_age_days}d at ${shortSha(report.commit)}.`);
  } else {
    for (const kind of ["score", "proof"]) {
      const missing = attention.filter(c => c.kind === kind && c.status === "missing");
      if (missing.length) lines.push(`  Missing ${kind} evidence: ${missing.map(c => c.name).join(", ")}`);
    }
    for (const c of attention) {
      if (c.status === "missing" && c.kind !== "gate") continue;
      lines.push(`  ${c.status.padEnd(7)}  ${c.id.padEnd(26)}  ${c.detail}`);
    }
  }

  if (report.skipped_subchecks.length) {
    lines.push("Skipped sub-checks:");
    for (const s of report.skipped_subchecks) {
      lines.push(`  ${s.id}  ${s.note}`);
    }
  }

  const rej = report.rejected;
  const ignored = [
    rej.wrong_commit_scores && `${rej.wrong_commit_scores} wrong-SHA score(s)`,
    rej.dirty_scores && `${rej.dirty_scores} dirty score(s)`,
    rej.dirty_proof_reports && `${rej.dirty_proof_reports} dirty proof report(s)`,
    rej.other_commit_proof_reports && `${rej.other_commit_proof_reports} other-SHA proof report(s)`,
  ].filter(Boolean);
  if (ignored.length) lines.push(`Ignored (not counted): ${ignored.join(", ")}.`);

  lines.push(`Scope: read-only score store + proof receipts (parity output file contents: ${COMPANION_OUTPUT_AUDIT}).`);
  return lines.join("\n");
}

export function formatJson(report) {
  return JSON.stringify(report, null, 2);
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const out = deps.out ?? console.log;
  const err = deps.err ?? console.error;
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { ...FLAGS, help: { type: "boolean", short: "h" } } }));
  } catch (e) {
    err(`${usageText(import.meta)}\n\n${e.message.split(". To specify")[0]}`);
    return 2;
  }
  if (values.help) {
    out(usageText(import.meta));
    return 0;
  }
  for (const [k, v] of Object.entries(values)) {
    if (v === "") {
      err(`${usageText(import.meta)}\n\n--${k} is empty. Give it a value or leave it out.`);
      return 2;
    }
  }
  if (values.json && values.both) {
    err("Pass either --json or --both, not both.");
    return 2;
  }
  const maxAgeDays = values["max-age-days"] == null ? 7 : Number(values["max-age-days"]);
  if (!(Number.isFinite(maxAgeDays) && maxAgeDays > 0)) {
    err("--max-age-days needs a positive number.");
    return 2;
  }

  try {
    const report = await assessReleaseReadiness({
      commit: values.commit ?? "HEAD",
      baselineRef: values.baseline,
      maxAgeDays,
      now: values.now ?? new Date().toISOString(),
      ...(values.store && { store: resolve(values.store) }),
      ...(values.dist && { dist: resolve(values.dist) }),
      ...(values["proofs-dir"] && { proofsDir: resolve(values["proofs-dir"]) }),
      requireMutations: Boolean(values["require-mutations"]),
      ...deps.options,
    });
    if (values.json) out(formatJson(report));
    else if (values.both) out(formatHuman(report) + "\n\n" + formatJson(report));
    else out(formatHuman(report));
    return report.ready ? 0 : 1;
  } catch (e) {
    err(e.message);
    return 2;
  }
}

if (isMain(import.meta)) {
  readArgs("release:status", import.meta, FLAGS);
  process.exitCode = await main();
}
