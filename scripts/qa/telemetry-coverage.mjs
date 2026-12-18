// Telemetry coverage: does every live tool, and every CLI command, send the full basic event set?
// tests/qa/telemetry-coverage.spec.mjs runs each live tool's sample in Chrome and judges what the
// page sent with judgeWeb. scripts/qa/telemetry-coverage-cli.mjs runs each CLI command and judges
// its diagnostics row with judgeCli. Both write one matrix (tool x required item -> ok, missing,
// invalid or allowlisted) and score records. See docs/telemetry.md#validation-and-limits.
//
// Every verdict is a fixed label. Details name event/action labels and field names only, never
// values a person could have typed.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema, validEvent } from "../../src/worker/observability.js";
import { appendScores, gitState, score } from "../loop/contracts.mjs";
import { LOCAL_TOOLS } from "../../packages/tooldrawer/src/catalog.mjs";

export const CHECK = "telemetry-coverage";
export const MATRIX_VERSION = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The run outcome, from the code: `begin()` in src/ui/metrics.js ends every run with exactly one
// run_finished whose action is the result. The collector accepts only these results
// (eventSchema.actions.run_finished). A failure ending (failed, timeout, blocked) also names a
// fixed `problem` when the run had an error object, and drawers add the last `stage`. A coverage
// run uses each tool's own sample, so its run must end in success: ready or step_complete.
export const RUN_RESULTS = eventSchema.actions.run_finished;
export const SUCCESS = ["ready", "step_complete"];
export const FAILURE = ["failed", "timeout", "blocked"];

// Required items for one website tool run at the basic level, in matrix order.
export const WEB_ITEMS = ["valid", "tool_opened", "run_started", "run_finished", "outcome", "ttfv",
  "model_load", "load", "backend", "model_rev", "model_variant", "runtime"];
// Items only a tool that loads a model must have. A tool marked `noModel` in the catalog skips them.
export const MODEL_ITEMS = ["model_load", "load", "backend", "model_rev", "model_variant", "runtime"];
// Required items for one CLI command run with TOOLDRAWER_DIAGNOSTICS=1.
export const CLI_ITEMS = ["reported", "valid", "accepted", "command", "outcome", "durations", "delivery",
  "model_rev", "model_variant", "runtime"];

// Model identity labels still being added for these tools (goal 5, branch goal5/model-identity).
// Only model_rev, model_variant and runtime may appear here, only for named live tools or CLI
// commands ("cli.<command>"), and this list must reach empty. Every other gap fails the run.
export const IDENTITY = ["model_rev", "model_variant", "runtime"];
// Measured on 2026-12-18 (dist/telemetry-coverage matrix). Remove an entry as soon as its labels
// ship; checkAllowlist() rejects anything that is not an identity field of a known tool.
const REV = ["model_rev"], REV_VARIANT = ["model_rev", "model_variant"], ALL = ["model_rev", "model_variant", "runtime"];
export const ALLOWLIST = Object.freeze({
  // Source-pinned embedding and name models (compact-worker.js, workflow models).
  compare: REV, "client-check": REV, "fit-thread": REV, "private-copy": REV, cluster: REV, "find-source": REV, feedback: REV,
  "speaker-turns": REV, "translate-subtitles": REV,
  // Source-pinned image models and MediaPipe tasks: no pinned revision label and no variant in the file name.
  upscale: REV_VARIANT, trace: REV_VARIANT, dumpling: REV_VARIANT, "blur-faces": REV_VARIANT, "find-sound": REV_VARIANT,
  // RNNoise weights ship inside the pinned package; Erase can be served a compact or the original file.
  "clean-audio": REV_VARIANT, erase: ["model_variant"], "cli.clean-audio": ["model_variant"],
  // The visual worker sends no labels yet.
  attention: ALL, charts: ALL, grab: ALL, whiteboard: ALL, takes: ALL,
});

export const liveTools = () => TOOLS_CATALOG.filter(t => t.status === "live");
export const usesModel = tool => !tool.noModel;

// `--tools a,b` or TD_COVERAGE_TOOLS. Unknown ids are an error, not a silent skip.
export function pickTools(filter, all = liveTools()) {
  if (!filter) return all;
  const ids = String(filter).split(",").map(s => s.trim()).filter(Boolean);
  const unknown = ids.filter(id => !all.some(t => t.id === id));
  if (unknown.length) throw Error("Unknown live tool: " + unknown.join(", "));
  return all.filter(t => ids.includes(t.id));
}

const label = e => e.event + "/" + e.action;

// Judge every event one website tool page sent. `events` are the raw /api/events items.
export function judgeWeb(tool, events) {
  const id = tool.id;
  const items = {}, detail = {};
  const set = (item, verdict, why) => {
    items[item] = verdict;
    if (why?.length) detail[item] = [...new Set(why)].slice(0, 12);
  };
  // 1. The real collector's validator, on a copy, without stripping: a basic event with a field
  //    outside the contract is invalid, not silently trimmed.
  const rejected = events.filter(e => !validEvent(structuredClone(e)));
  set("valid", events.length && !rejected.length ? "ok" : events.length ? "invalid" : "missing", rejected.map(label));
  const mine = events.filter(e => e.tool === id);
  set("tool_opened", mine.some(e => e.event === "tool_opened") ? "ok" : "missing");
  const starts = mine.filter(e => e.event === "run_started" && UUID.test(e.run ?? ""));
  set("run_started", starts.length ? "ok" : "missing");
  const runs = new Set(starts.map(e => e.run));
  const ends = mine.filter(e => e.event === "run_finished" && runs.has(e.run));
  const unpaired = starts.filter(s => !ends.some(e => e.run === s.run));
  set("run_finished", !starts.length || !ends.length ? "missing" : unpaired.length ? "invalid" : "ok",
    unpaired.map(s => "unfinished/" + s.action));
  const bad = ends.filter(e => !RUN_RESULTS.includes(e.action) || (FAILURE.includes(e.action) && !e.problem));
  const won = ends.some(e => SUCCESS.includes(e.action));
  set("outcome", !ends.length ? "missing" : bad.length || !won ? "invalid" : "ok",
    [...bad, ...(won ? [] : ends)].map(label));
  const values = mine.filter(e => e.event === "ttfv");
  const goodValue = values.some(e => Number.isInteger(e.ttfv_ms) && e.ttfv_stage === e.action && e.input_kind);
  set("ttfv", !values.length ? "missing" : goodValue ? "ok" : "invalid", values.map(label));

  const model = usesModel(tool);
  // One page runs one tool, so every model load on it served that tool. Each must say so.
  const loads = events.filter(e => e.event === "model_load");
  for (const item of MODEL_ITEMS) if (!model) items[item] = "exempt";
  if (model) {
    const stages = new Set(loads.map(e => e.action));
    const elsewhere = loads.filter(e => e.tool !== id);
    set("model_load", !loads.length ? "missing" : !stages.has("start") || !stages.has("ready") ? "missing"
      : elsewhere.length ? "invalid" : "ok",
    [...(stages.has("start") ? [] : ["model_load/start"]), ...(stages.has("ready") ? [] : ["model_load/ready"]),
      ...elsewhere.map(e => "tool:" + e.tool)]);
    const field = (item, ok) => {
      if (!loads.length) return set(item, "missing");
      const without = loads.filter(e => !ok(e[item]));
      set(item, without.length ? "missing" : "ok", without.map(e => e.model_id + "/" + e.action));
    };
    field("load", v => UUID.test(v ?? ""));
    field("backend", v => typeof v === "string" && v.length > 0);
    for (const item of IDENTITY) field(item, v => typeof v === "string" && v.length > 0 && v !== "other");
  }
  return allow(id, items, detail);
}

// A diagnostics row the CLI sent, the collector's answer to it and the command's own exit.
// `row` is the parsed body (or undefined), `status` the real /api/local-events handler's reply,
// `exit` the process exit code, `model` whether the command loads a model.
export function judgeCli(command, { rows = [], valid, status, exit, model }) {
  const items = {}, detail = {};
  const set = (item, verdict, why) => {
    items[item] = verdict;
    if (why?.length) detail[item] = why;
  };
  const row = rows[0];
  set("reported", rows.length === 1 ? "ok" : rows.length ? "invalid" : "missing", rows.length > 1 ? ["rows:" + rows.length] : []);
  if (!row) {
    for (const item of CLI_ITEMS.slice(1)) items[item] = IDENTITY.includes(item) && !model ? "exempt" : "missing";
    return allow("cli." + command, items, detail);
  }
  set("valid", valid ? "ok" : "invalid");
  set("accepted", status === 204 ? "ok" : "invalid", status === 204 ? [] : ["status:" + status]);
  set("command", row.tool === command ? "ok" : "invalid", row.tool === command ? [] : ["tool:" + row.tool]);
  const ok = row.ok === true && exit === 0 && !("err_code" in row);
  set("outcome", typeof row.ok !== "boolean" ? "missing" : ok ? "ok" : "invalid",
    ok ? [] : ["ok:" + row.ok, "exit:" + exit, ...(row.err_code ? ["err_code:" + row.err_code] : [])]);
  const int = v => Number.isSafeInteger(v) && v >= 0;
  set("durations", row.ms > 0 && int(row.ms) && int(row.download_ms) ? "ok" : "missing",
    ["ms", "download_ms"].filter(k => !int(row[k])));
  set("delivery", ["hits", "attempts", "bytes"].every(k => int(row[k])) ? "ok" : "missing");
  for (const k of IDENTITY) {
    if (!model) items[k] = "exempt";
    else set(k, typeof row[k] === "string" && row[k] && row[k] !== "other" ? "ok" : "missing");
  }
  return allow("cli." + command, items, detail);
}

function allow(key, items, detail) {
  for (const item of ALLOWLIST[key] ?? []) if (items[item] === "missing") items[item] = "allowlisted";
  const gaps = Object.entries(items).filter(([, v]) => v === "missing" || v === "invalid").map(([k]) => k);
  return { items, detail, gaps, allowlisted: Object.entries(items).filter(([, v]) => v === "allowlisted").map(([k]) => k) };
}

// Allowlist rules: identity fields only, for named tools or commands that exist.
export function checkAllowlist(list = ALLOWLIST, commands = LOCAL_TOOLS.map(t => t.cliName)) {
  const tools = new Set(liveTools().map(t => t.id));
  for (const [key, fields] of Object.entries(list)) {
    const known = key.startsWith("cli.") ? commands.includes(key.slice(4)) : tools.has(key);
    if (!known) throw Error("Allowlist names an unknown tool: " + key);
    for (const f of fields)
      if (!IDENTITY.includes(f)) throw Error("Allowlist may hold model identity fields only: " + key + "/" + f);
  }
  return true;
}

export const matrixDir = port => join("dist/telemetry-coverage", String(port));

// Merge one half (web or cli) into dist/telemetry-coverage/<port>/matrix.json.
export function writeMatrix(port, half, rows, extra = {}) {
  const dir = matrixDir(port);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "matrix.json");
  let matrix = { v: MATRIX_VERSION, items: { web: WEB_ITEMS, cli: CLI_ITEMS }, allowlist: ALLOWLIST, web: {}, cli: {} };
  if (existsSync(file)) {
    try {
      const old = JSON.parse(readFileSync(file, "utf8"));
      if (old.v === MATRIX_VERSION) matrix = { ...matrix, web: old.web ?? {}, cli: old.cli ?? {}, runs: old.runs ?? {} };
    } catch { /* A broken file is replaced. */ }
  }
  matrix[half] = { ...matrix[half], ...rows };
  matrix.runs = { ...matrix.runs, [half]: { ...extra, commit: gitState().commit, at: new Date().toISOString() } };
  matrix.summary = summarize(matrix);
  writeFileSync(file, JSON.stringify(matrix, null, 1) + "\n");
  return { file, matrix };
}

export function summarize(matrix) {
  const half = rows => {
    const list = Object.values(rows);
    const count = v => list.reduce((n, r) => n + Object.values(r.items).filter(x => x === v).length, 0);
    return { tools: list.length, complete: list.filter(r => !r.gaps.length).length,
      ok: count("ok"), missing: count("missing"), invalid: count("invalid"), allowlisted: count("allowlisted"), exempt: count("exempt") };
  };
  return { web: half(matrix.web), cli: half(matrix.cli) };
}

// One score per tool (gaps must be zero) and one per half. Appends to dist/scores/<commit>.jsonl.
export function writeScores(half, rows, { run_id, wall_ms } = {}) {
  const records = [];
  const prefix = half === "cli" ? "cli." : "";
  for (const [id, row] of Object.entries(rows)) {
    records.push(score({ check: CHECK, tool: prefix + id, metric: "missing_items", value: row.gaps.length, unit: "count",
      better: "lower", threshold: { op: "<=", value: 0 }, run_id }));
    if (row.allowlisted.length) records.push(score({ check: CHECK, tool: prefix + id, metric: "allowlisted_items",
      value: row.allowlisted.length, unit: "count", better: "lower", run_id }));
  }
  const list = Object.values(rows);
  if (list.length) {
    records.push(score({ check: CHECK, tool: null, metric: half + "_complete_rate", value: list.filter(r => !r.gaps.length).length / list.length,
      unit: "ratio", better: "higher", threshold: { op: ">=", value: 1 }, n: list.length, run_id }));
    if (wall_ms != null) records.push(score({ check: CHECK, tool: null, metric: half + "_wall_ms", value: wall_ms, unit: "ms",
      better: "lower", n: list.length, run_id }));
  }
  return appendScores(records);
}

// A short table for the terminal: one line per tool with its gaps.
export function report(half, rows) {
  const lines = [];
  for (const [id, row] of Object.entries(rows)) {
    const gaps = row.gaps.map(g => g + (row.detail[g] ? "(" + row.detail[g].join(" ") + ")" : ""));
    lines.push((row.gaps.length ? "GAP " : "ok  ") + (half === "cli" ? "cli." : "") + id +
      (gaps.length ? ": " + gaps.join(", ") : "") + (row.allowlisted.length ? " [allowlisted: " + row.allowlisted.join(", ") + "]" : ""));
  }
  return lines.join("\n");
}
