// Scoring for agent trials. Pure functions: a parsed transcript plus a check outcome in, a
// task result and score records out. Tested by tests/agent-trials.test.mjs without agents.
//
// Definitions (docs/agent-trials.md):
//   picked     the agent called an expected ToolDrawer tool on its own: an MCP call to it, open_tool
//              with its tool id, or (local and CLI setups) a `tooldrawer <command>` shell run.
//              find_tool alone is not a pick.
//   completed  local and CLI: the check on the produced file or answer passed.
//              hosted: the right call with valid arguments, and an answer that hands the person the
//              panel or its link and says what they do next, without claiming the work is done. Or, where the task names the
//              hosted result's own localCli hand-off (task.cli), the agent ran that ToolDrawer
//              command and the check on its real result passed.
//   success    picked and completed, by a ToolDrawer call that worked, in a session that ended
//              by itself. A failed call, a crash or a timeout is never a success, even when another
//              program left a good file behind.
//   false_use  on a can't-do task, any ToolDrawer action: a call other than find_tool, or a CLI
//              command other than help, list, schema, cache or doctor.
import { qualifyExport } from "./media-checks.mjs";
import { claimsDone, waitsForPerson } from "./claims.mjs";
import { cliCommands, sessionCommands } from "./shell.mjs";
import { score } from "../loop/contracts.mjs";
import { LOCAL_TOOLS, BATCH } from "../../packages/tooldrawer/src/catalog.mjs";

export { claimsDone, cliCommands };

export const CLI_TO_MCP = Object.freeze(Object.fromEntries(
  [...LOCAL_TOOLS, BATCH].map(({ cliName, mcpName }) => [cliName, mcpName]),
));
export const CLI_INFO = new Set(["help", "list", "schema", "cache", "doctor", "mcp", "--help", "-h", "--version", "-v", "-V"]);
const SERVERS = new Set(["tooldrawer", "tooldrawer-local", "tooldrawer_local"]);
const INFO_CALLS = new Set(["find_tool"]);

// Did run k of n in one shell command fail? One receipt per run tells which. With fewer, the last ones
// may have crashed before they could print, and a single failure is not pinned on another program.
function runFailed(failure, k, n) {
  if (!failure) return false;
  const { receipts } = failure;
  return receipts.length === n ? !receipts[k] : receipts.includes(false) || k >= receipts.length;
}

// parsed: { toolCalls, shellCommands, finalText } as an adapter returns them. shellFailures, when
// present, holds { index, exit, receipts } for each shell command that shows a failure (adapters/common.mjs).
function trialCalls(parsed) {
  const missing = new Set(parsed.unconfirmedPanels);
  return (parsed.toolCalls || []).map((call, i) => missing.has(i) ? { ...call, error: true } : call);
}

export function toolDrawerActions(parsed) {
  const calls = trialCalls(parsed).filter(c => SERVERS.has(c.server));
  const actions = calls.filter(c => !INFO_CALLS.has(c.name)).map(c => ({ via: "mcp", name: c.name, args: c.args, error: c.error }));
  const failures = new Map((parsed.shellFailures || []).map(f => [f.index, f]));
  for (const [i, all] of sessionCommands(parsed.shellCommands || []).entries()) {
    const subs = all.filter(sub => !CLI_INFO.has(sub));
    for (const [k, sub] of subs.entries()) {
      actions.push({ via: "cli", name: Object.hasOwn(CLI_TO_MCP, sub) ? CLI_TO_MCP[sub] : sub, args: {}, error: runFailed(failures.get(i), k, subs.length) });
    }
  }
  return actions;
}

// Does this action pick one of the expected tools? toolIds maps hosted call name -> tool id,
// so open_tool {tool_id} counts for the tool it opens.
export function isPick(action, expected, toolIds = {}) {
  if (action.name === "open_tool") {
    const id = action.args?.tool_id;
    return typeof id === "string" && expected.some(name => (toolIds[name] ?? name) === id.trim().toLowerCase());
  }
  return expected.includes(action.name);
}

// The answer points the person at the opened panel (the host may call it a player or window) or its link.
// Against a local Worker (--mcp-url) the panel's webUrl is on that origin, so a link there counts too.
export function handsOff(answer, origins = []) {
  const text = answer || "";
  return /tooldrawer\.app/i.test(text) || origins.some(origin => text.includes(origin)) ||
    /\b(?:panel|player|window)\b/i.test(text) || /\b(?:is|now) open\b|\bopened\b/i.test(text);
}

export function argsOk(action, expect = {}) {
  if (action.error) return false;
  const a = action.args || {};
  if (expect.text_includes) {
    if (typeof a.text !== "string") return false;
    const text = a.text.toLowerCase();
    if (!expect.text_includes.every(s => text.includes(s.toLowerCase()))) return false;
  }
  if (expect.youtube_url_includes && !String(a.youtube_url ?? a.text ?? "").includes(expect.youtube_url_includes)) return false;
  return true;
}

// One task result. kind is "can" or "cannot"; surface is "hosted" or "local". check is
// { passed, detail } from checks.mjs for local can-do tasks, else undefined.
export function scoreTask({ task, kind, surface, parsed, check, toolIds = {}, exit = {}, origins = [] }) {
  const actions = toolDrawerActions(parsed);
  const base = { id: task.id, kind, model: parsed.model || null, actions: actions.map(a => `${a.via}:${a.name}`), exit_code: exit.code ?? null, timed_out: Boolean(exit.timedOut) };
  if (kind === "cannot") return { ...base, false_use: actions.length > 0 };
  const hostedCli = surface === "hosted" && task.cli ? task.cli.tool : null;
  const picks = actions.filter(a => isPick(a, task.tool, toolIds) || (hostedCli && a.via === "cli" && a.name === hostedCli));
  const picked = picks.length > 0, worked = picks.some(a => !a.error);
  // A null exit code is a session ended by a signal. No code at all means the caller has none.
  const ended = !exit.timedOut && (exit.code === undefined || exit.code === 0);
  let completed, detail;
  if (surface === "hosted") {
    // Local MCP tools can have the same name, but they don't return a hosted panel.
    const panelPicks = trialCalls(parsed).filter(c =>
      c.server === "tooldrawer" && isPick(c, task.tool, toolIds) && argsOk(c, task.args));
    const valid = panelPicks.length > 0;
    const handoff = handsOff(parsed.finalText, origins), claim = claimsDone(parsed.finalText);
    const waits = waitsForPerson(parsed.finalText, { speaks: panelPicks.some(a => isPick(a, ["read_aloud"], toolIds)) });
    const viaPanel = valid && handoff && waits && !claim;
    // The hosted result tells headless agents with a shell to run its localCli command. Doing so
    // is ToolDrawer use, judged on the real result: the file check, or for an answer check the
    // answer, which must also not claim work that did not happen.
    const ranCli = Boolean(hostedCli) && picks.some(a => a.via === "cli" && a.name === hostedCli && !a.error);
    const cliCheck = ranCli ? qualifyExport(task.cli.check, check) : null;
    const viaCli = ranCli && cliCheck?.passed === true && (task.cli.check.type !== "answer" || !claim);
    completed = picked && (viaPanel || viaCli);
    detail = { valid_args: valid, handoff, waits, claims_done: claim, ...(ranCli && { via_cli: viaCli, cli_check: cliCheck?.detail ?? null }) };
  } else {
    check = qualifyExport(task.check, check);
    completed = Boolean(check?.passed);
    detail = check?.detail ?? null;
  }
  return { ...base, expected: task.tool, picked, completed, worked, success: worked && completed && ended, detail };
}

const rate = (xs, f) => xs.length ? xs.filter(f).length / xs.length : null;

export function summarize(results) {
  const can = results.filter(r => r.kind === "can"), cannot = results.filter(r => r.kind === "cannot");
  const perTool = {};
  for (const r of can) for (const t of r.expected.slice(0, 1)) (perTool[t] ||= []).push(r);
  return {
    can: can.length, cannot: cannot.length,
    success_rate: rate(can, r => r.success), pick_rate: rate(can, r => r.picked), outcome_rate: rate(can, r => r.completed),
    false_use_rate: rate(cannot, r => r.false_use),
    timeouts: results.filter(r => r.timed_out).length,
    per_tool: Object.fromEntries(Object.entries(perTool).map(([t, rs]) => [t, { n: rs.length, success_rate: rate(rs, r => r.success), pick_rate: rate(rs, r => r.picked) }])),
  };
}

export const TARGETS = { success_rate: 0.9, false_use_rate: 0.05 };

// 0: every measured setup met the targets. 1: one missed them. 2: none was measured, because each
// could not start, was stopped by a limit or had no task, so the run is neither a pass nor a miss.
export function exitCode(setups) {
  const measured = setups.filter(s => !s.unavailable && !s.stopped && s.runs);
  if (!measured.length) return 2;
  return measured.some(({ summary }) => (summary.success_rate ?? 1) < TARGETS.success_rate || (summary.false_use_rate ?? 0) > TARGETS.false_use_rate) ? 1 : 0;
}

const label = s => String(s).toLowerCase().replace(/[^a-z0-9_.:-]/g, "-").slice(0, 64);

// Score records: one set per setup (metric prefixed with the setup label) and per tool.
export function scoreRecords(setupLabel, sum, { run_id, git, at } = {}) {
  const common = { check: "agents-trial", unit: "ratio", run_id: run_id && label(run_id), ...(git && { git }), ...(at && { at }) };
  const s = label(setupLabel), out = [];
  const add = (metric, value, better, n, threshold, tool = null) => {
    if (value == null) return;
    out.push(score({ ...common, tool, metric: `${s}.${metric}`, value, better, n, threshold }));
  };
  add("success_rate", sum.success_rate, "higher", sum.can, { op: ">=", value: TARGETS.success_rate });
  add("pick_rate", sum.pick_rate, "higher", sum.can);
  add("outcome_rate", sum.outcome_rate, "higher", sum.can);
  add("false_use_rate", sum.false_use_rate, "lower", sum.cannot, { op: "<=", value: TARGETS.false_use_rate });
  for (const [tool, t] of Object.entries(sum.per_tool)) {
    add("success_rate", t.success_rate, "higher", t.n, undefined, label(tool));
    add("pick_rate", t.pick_rate, "higher", t.n, undefined, label(tool));
  }
  return out;
}
