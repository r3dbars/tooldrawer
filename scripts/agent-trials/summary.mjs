// The rubric table for agent trials: `npm run agents:trial -- --summary`.
//
// Reads the agents-trial score records in dist/scores and, for each setup label, keeps the full
// runs (every can-do and can't-do task, not --only or --sample) at the newest commit that has
// any. It prints runs, success mean and min, pick and outcome means, the worst false use, and a
// verdict: every run must reach the success target and stay under the false-use target, so the
// verdict reads the minimum and the maximum, not the mean.
//
// rubricRows() is pure and tested by tests/agent-trials.test.mjs.
import { TARGETS } from "./score.mjs";

// Setups the owner chose not to run. Shown in the table, left out of pass and fail.
export const OWNER_SKIPPED = { cursor: "owner skipped (sign-in)" };

const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

// records: score records. setups: base setup ids in display order. full: { hosted, local, cannot }
// task counts of a full run. unavailable: { label: reason } from the newest run summaries.
export function rubricRows(records, { setups, full, unavailable = {}, stopped = new Set(), commit } = {}) {
  const runs = new Map(); // label -> run_id -> { commit, at, dirty, metrics }
  for (const r of records) {
    if (r.check !== "agents-trial" || r.tool !== null) continue;
    const m = /^(.+)\.(success_rate|pick_rate|outcome_rate|false_use_rate)$/.exec(r.metric);
    if (!m) continue;
    const [, label, metric] = m;
    if (stopped.has(label + "/" + r.run_id)) continue;
    const byRun = runs.get(label) || new Map(); runs.set(label, byRun);
    const run = byRun.get(r.run_id) || { run_id: r.run_id, commit: r.commit, dirty: r.dirty, at: r.at, metrics: {}, n: {} };
    byRun.set(r.run_id, run);
    run.metrics[metric] = r.value; run.n[metric] = r.n;
    if (r.at > run.at) run.at = r.at;
  }
  const base = label => setups.find(s => label === s || label.startsWith(s + "-"));
  const labels = [...new Set([...setups, ...runs.keys(), ...Object.keys(unavailable)])].filter(base)
    .sort((a, b) => setups.indexOf(base(a)) - setups.indexOf(base(b)) || (a === base(a) ? -1 : b === base(b) ? 1 : a.localeCompare(b)));
  return labels.map(label => {
    const agent = label.split("-")[0];
    const surface = /-remote/.test(label) ? "hosted" : "local";
    const isFull = run => run.n.success_rate === full[surface] && run.n.false_use_rate === full.cannot;
    const all = [...(runs.get(label)?.values() || [])].filter(isFull);
    if (OWNER_SKIPPED[agent] && !all.length) return { setup: label, status: "skipped", note: "not run: " + OWNER_SKIPPED[agent] };
    if (!all.length) return { setup: label, status: "not_run", note: "not run" + (unavailable[label] ? ": " + unavailable[label] : "") };
    const newest = all.reduce((a, b) => (b.at > a.at ? b : a));
    // The table prints short commit ids, so a short one finds its runs too.
    const rs = all.filter(r => r.commit.startsWith(commit || newest.commit));
    if (!rs.length) return { setup: label, status: "not_run", note: `no full run at ${commit.slice(0, 7)}` };
    const at = rs[0].commit;
    const s = rs.map(r => r.metrics.success_rate), f = rs.map(r => r.metrics.false_use_rate);
    const row = {
      setup: label, status: "measured", commit: at, dirty: rs.some(r => r.dirty), runs: rs.length,
      success_mean: mean(s), success_min: Math.min(...s), pick_mean: mean(rs.map(r => r.metrics.pick_rate)),
      outcome_mean: mean(rs.map(r => r.metrics.outcome_rate)), false_use_max: Math.max(...f),
    };
    row.pass = row.success_min >= TARGETS.success_rate && row.false_use_max <= TARGETS.false_use_rate;
    return row;
  });
}

const pct = v => v == null ? "–" : (v * 100).toFixed(1) + "%";
export function rubricTable(rows) {
  const out = [["setup", "commit", "runs", "success mean", "success min", "pick", "outcome", "false use max", "verdict"]];
  for (const r of rows) {
    if (r.status !== "measured") { out.push([r.setup, "–", "0", "–", "–", "–", "–", "–", r.note]); continue; }
    out.push([r.setup, r.commit.slice(0, 7) + (r.dirty ? "+dirty" : ""), String(r.runs), pct(r.success_mean), pct(r.success_min), pct(r.pick_mean), pct(r.outcome_mean), pct(r.false_use_max), r.pass ? "pass" : "FAIL"]);
  }
  const w = out[0].map((_, i) => Math.max(...out.map(r => r[i].length)));
  const lines = out.map(r => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd());
  const measured = rows.filter(r => r.status === "measured");
  lines.push("", `targets: success min >= ${pct(TARGETS.success_rate)} and false use max <= ${pct(TARGETS.false_use_rate)} on every run.`
    + ` ${measured.filter(r => r.pass).length} of ${measured.length} measured setups pass; ${rows.filter(r => r.status === "not_run").length} not run; ${rows.filter(r => r.status === "skipped").length} skipped by the owner.`);
  return lines.join("\n");
}
