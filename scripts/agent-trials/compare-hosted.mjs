// Compare saved hosted trials on their common tasks. Print JSON without starting agents,
// executing recorded calls, checking files again or writing to the trial directories.
//
//   node scripts/agent-trials/compare-hosted.mjs --run <trial-directory> [--run <another-directory> ...]
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { isMain, readArgs, refuse } from "../args.mjs";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { parseSetup, ROOT, SETUPS } from "./agents.mjs";
import { scoreTask, summarize, toolDrawerActions } from "./score.mjs";

const read = file => JSON.parse(readFileSync(file, "utf8"));
const toolIds = Object.fromEntries(TOOL_REGISTRY.filter(t => t.mcpToolName).map(t => [t.mcpToolName, t.id]));
const count = (rows, test) => rows.filter(test).length;
const label = value => typeof value === "string" && /^[\w.-]{1,80}(?:\/[\w.-]{1,80})?$/.test(value) ? value : null;

function replay(dir, adapter, origins, task, kind) {
  const saved = read(join(dir, "result.json"));
  if (saved.aborted) return "aborted";
  if (saved.id !== task.id || saved.kind !== kind || JSON.stringify(saved.expected) !== JSON.stringify(task.tool)) return "changed";
  if (!(saved.exit_code === null || Number.isInteger(saved.exit_code)) || typeof saved.timed_out !== "boolean") return "unreadable";
  const parsed = adapter.parse(readFileSync(join(dir, "transcript.jsonl"), "utf8"));
  if (parsed.error?.startsWith("provider:")) return "aborted";
  const actions = toolDrawerActions(parsed);
  // No decision and no answer cannot establish that an agent declined an unsupported job.
  if (!actions.length && !parsed.finalText?.trim() && kind === "cannot") return "no_answer";
  const exit = { code: saved.exit_code, timedOut: saved.timed_out };
  if (kind === "cannot" && !actions.length && (exit.timedOut || exit.code !== 0)) return "interrupted";
  const result = scoreTask({ task, kind, surface: "hosted", parsed, check: saved.check, toolIds, origins, exit });
  const lookups = count(parsed.toolCalls, c => c.server === "tooldrawer" && c.name === "find_tool");
  return { ...result, ms: saved.ms, lookups, failed: count(actions, a => a.error), reused: !!saved.check };
}

function loadRun(dir, run, tasks) {
  const summary = read(join(dir, "summary.json"));
  if (!Array.isArray(summary.setups)) throw Error("Invalid trial summary.");
  const url = new URL(summary.mcp_url);
  if (!["https:", "http:"].includes(url.protocol)) throw Error("Expected an HTTP endpoint.");
  const source = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? "loopback" : "remote";
  const commit = typeof summary.commit === "string" && /^[a-f0-9]{7,40}$/.test(summary.commit) ? summary.commit : null;
  const edition = url.pathname.replace(/\/$/, "") === "/mcp/claude" ? "directory" : "full";
  return summary.setups.map(s => {
    // Never use a supplied folder label to discover more transcripts.
    const known = SETUPS.includes(s.id);
    const meta = { run, commit, dirty: summary.dirty === true, source, edition, setup: known ? s.id : null };
    if (summary.oracle || s.version === "oracle") return { ...meta, skipped: "oracle" };
    if (!known || s.label !== s.id || parseSetup(s.id).surface !== "hosted" || s.surface !== "hosted") return { ...meta, skipped: "other_setup" };
    if (s.unavailable || s.stopped) return { ...meta, skipped: s.unavailable ? "unavailable" : "stopped" };
    const { adapter } = parseSetup(s.id);
    const rows = new Map(), excluded = {};
    // Only read current public task ids. A run may contain retired or unrelated rows.
    for (const [kind, list] of Object.entries(tasks)) for (const task of list) {
      let result;
      try {
        result = replay(join(dir, s.id, task.id), adapter, [url.origin], task, kind);
      } catch (e) {
        if (e.code === "ENOENT") result = "missing";
        else if (e instanceof SyntaxError) result = "unreadable";
        else throw e;
      }
      if (typeof result === "string") excluded[result] = (excluded[result] ?? 0) + 1;
      else rows.set(task.id, result);
    }
    return { ...meta, version: label(s.version), model: label(s.model), excluded, rows };
  });
}

function measure(rows) {
  const times = rows.map(r => r.ms).filter(ms => Number.isFinite(ms) && ms >= 0).sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1] ?? null;
  const metrics = summarize(rows);
  const outcome = metrics.can ? {
    success_rate: metrics.success_rate, pick_rate: metrics.pick_rate, per_tool: metrics.per_tool,
    valid_panel_calls: count(rows, r => r.detail.valid_args),
    panel_handoffs: count(rows, r => r.success && !r.detail.via_cli),
    saved_cli_checks: count(rows, r => r.reused),
    cli_successes: count(rows, r => r.success && r.detail.via_cli),
    claims_done: count(rows, r => r.detail.claims_done),
  } : { false_use_rate: metrics.false_use_rate };
  return {
    tasks: rows.length, ...outcome, timeouts: metrics.timeouts,
    lookups: rows.reduce((sum, r) => sum + r.lookups, 0),
    actions: rows.reduce((sum, r) => sum + r.actions.length, 0),
    failed_actions: rows.reduce((sum, r) => sum + r.failed, 0),
    misses: rows.filter(r => r.kind === "can" ? !r.success : r.false_use).map(r => r.id),
    saved_ms: { n: times.length, p50: percentile(0.5), p95: percentile(0.95) },
  };
}

export function compareHosted(directories) {
  const paths = directories.map(d => realpathSync(d));
  if (!paths.length || new Set(paths).size !== paths.length) throw Error("Supply each trial directory once.");
  const load = set => read(join(ROOT, "tests/agent-trials/tasks-" + set + ".json")).tasks;
  const tasks = { can: load("hosted"), cannot: load("cannot") };
  const setups = paths.flatMap((dir, i) => loadRun(dir, i + 1, tasks));
  const common = {};
  // A setup without usable negative controls contributes neither successes nor a denominator.
  for (const [kind, list] of Object.entries(tasks)) {
    const members = setups.filter(s => list.some(t => s.rows?.has(t.id)));
    const ids = members.length ? list.map(t => t.id).filter(id => members.every(s => s.rows.has(id))) : [];
    common[kind] = { available: list.length, setups: members.length, ids };
    for (const s of setups) {
      if (!s.rows) continue;
      s[kind] = ids.length && members.includes(s) ? measure(ids.map(id => s.rows.get(id))) : null;
    }
  }
  return { mode: "offline_replay", matched_by: "current task id, kind and expected calls", common,
    setups: setups.map(({ rows, ...s }) => s) };
}

if (isMain(import.meta)) {
  const { run } = readArgs(null, import.meta, { run: { type: "string", multiple: true } });
  if (!run?.length || run.some(dir => !dir.trim())) refuse("Give --run a saved trial directory.", import.meta);
  const report = compareHosted(run);
  console.log(JSON.stringify(report, null, 2));
  if (!report.common.can.ids.length && !report.common.cannot.ids.length) process.exitCode = 1;
}
