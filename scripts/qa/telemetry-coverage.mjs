// Telemetry coverage: does every live tool, and every CLI command, send the full basic event set?
// tests/qa/telemetry-coverage.spec.mjs runs each live tool's sample in Chrome and judges what the
// page sent with judgeWeb. scripts/qa/telemetry-coverage-cli.mjs runs each CLI command and judges
// its diagnostics row with judgeCli. Both write one matrix (tool x required item -> ok, missing,
// invalid or exempt) and score records. See docs/telemetry-reference.md#validation-and-limits.
//
// Every verdict is a fixed label. Details name event/action labels and field names only, never
// values a person could have typed.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { TOOLS_CATALOG } from "../../src/worker/catalog.js";
import { eventSchema, validEvent } from "../../src/worker/event-schema.js";
import { validQaRun } from "../../src/telemetry/qa-run.js";
import { isAuditTraffic, isTestTraffic } from "../posthog-scope.mjs";
import { appendScores, gitState, score } from "../loop/contracts.mjs";

export const CHECK = "telemetry-coverage";
export const MATRIX_VERSION = 3;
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
// `capability`: the visit's device capability snapshot went out before its first run_started.
export const WEB_ITEMS = ["valid", "tool_opened", "run_started", "capability", "run_finished", "outcome", "ttfv",
  "model_load", "load", "backend", "model_rev", "model_variant", "runtime", "run_backend"];
// Items only a tool that loads a model must have. A tool marked `noModel` in the catalog skips them.
export const MODEL_ITEMS = ["model_load", "load", "backend", "model_rev", "model_variant", "runtime", "run_backend"];
// A run ending names where it ran, cold or on a prepared worker: a backend the page could name
// (`other` is a gap) or `none` for a run with no model load that computed nothing.
export const COMPUTE_BACKENDS = ["javascript", "webgpu", "wasm"];
// Required items for one CLI command run with TOOLDRAWER_DIAGNOSTICS=audit.
// `cohort`: CPU architecture, Node major, OS major and the random process ID that group rows.
export const CLI_ITEMS = ["reported", "valid", "accepted", "command", "outcome", "durations", "delivery", "cohort",
  "model_rev", "model_variant", "runtime"];

// Model identity fields. Every model load must carry all three: there is no allowlist and no
// exception. A tool that cannot name its model fails the run until its telemetry is fixed.
export const IDENTITY = ["model_rev", "model_variant", "runtime"];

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

// Invalid payloads are precisely where arbitrary strings can appear. Report
// only known labels, even when describing why an event was rejected.
const known = (values, value) => values.includes(value) ? value : "invalid";
const action = e => known(eventSchema.actions[e.event], e.action);
const label = e => typeof e.event === "string" && Object.hasOwn(eventSchema.actions, e.event)
  ? e.event + "/" + action(e) : "invalid_event";

// A model load ends in exactly one of these stages (modelTimer in src/ui/metrics.js).
export const LOAD_ENDS = ["ready", "failed", "cancelled"];

// Load IDs seen on a page that have not reached an ending stage yet.
export function openLoads(events) {
  const seen = new Set(), ended = new Set();
  for (const e of events) {
    if (e?.event !== "model_load" || typeof e.load !== "string") continue;
    seen.add(e.load);
    if (LOAD_ENDS.includes(e.action)) ended.add(e.load);
  }
  return [...seen].filter(id => !ended.has(id));
}

// The browser increments before sending. Zero is never an emitted sequence.
export const validSequence = seq => Number.isSafeInteger(seq) && seq > 0 && seq <= eventSchema.numeric.seq;

// Coverage captures one page. Batches may arrive out of order, so join by
// attempt and use the page sequence, not arrival time. Model preload and the
// device snapshot belong to the page and need no run ID.
function runEvidence(events, id, surface, qaRun) {
  const mine = events.filter(e => e.tool === id);
  const starts = mine.filter(e => e.event === "run_started" && UUID.test(e.run ?? ""));
  const first = starts[0];
  const samePage = e => !first || (UUID.test(first.view_id) && e.view_id === first.view_id && e.visit === first.visit &&
    e.surface === (surface ?? first.surface) && e.qa_run === first.qa_run && (!qaRun || !e.qa_run || e.qa_run === qaRun));
  const byRun = new Map(starts.filter(samePage).map(s => [s.run, s]));
  // Repeated deliveries keep their event ID. A distinct start for the same
  // run is ambiguous even when both starts precede its only ending.
  const ambiguous = starts.some(s => !validSequence(s.seq) || !samePage(s) || byRun.get(s.run).id !== s.id);
  const afterStart = e => {
    const start = byRun.get(e.run);
    return samePage(e) && validSequence(start?.seq) && validSequence(e.seq) && e.seq > start.seq;
  };
  const reported = mine.filter(e => e.event === "run_finished" && samePage(e));
  const ends = reported.filter(afterStart);
  const outcomes = new Map(ends.map(e => [e.run, e]));
  const successes = new Set(ends.filter(e => SUCCESS.includes(e.action)).map(e => e.run));
  const unpaired = starts.filter(s => !samePage(s) || !outcomes.has(s.run));
  // Check every reported ending, including those without a usable sequence.
  // An orphan or a second event cannot disappear during the join.
  const conflicts = reported.filter(e => {
    const end = outcomes.get(e.run);
    return !end || end.id !== e.id || end.action !== e.action || !afterStart(e);
  });
  // One successful input can have several later steps. Playback can also
  // begin after the run ends. Neither requires a value for every step.
  const values = mine.filter(e => e.event === "ttfv");
  const goodValue = values.some(e => {
    if (!Number.isInteger(e.ttfv_ms) || e.ttfv_stage !== e.action || !e.input_kind) return false;
    // Keep missing starts and endings as their own gaps.
    if (starts.length && !afterStart(e)) return false;
    return !ends.length || successes.has(e.run);
  });
  // A later batch may contain the earliest start or the snapshot itself.
  const snaps = events.filter(e => e.event === "capability" && e.action === "snapshot");
  const leads = first && snaps.some(s => samePage(s) && validSequence(s.seq) &&
    starts.every(start => validSequence(start.seq) && s.seq < start.seq));
  const capability = !first || !snaps.length ? "missing" : leads ? "ok" : "invalid";
  return { mine, starts, capability, samePage, ambiguous, ends, successes, unpaired, conflicts, values, goodValue };
}

// Has one tool's page sent everything its sample will send? Every run it started has finished,
// its first value arrived, and every model load it began has ended. A first value can need no
// model: the Voice example plays a recorded take while the model the panel prepares on open is
// still loading. Closing the page then would cut that load off before its ready mark.
export function settledWeb(events, id, { surface, qaRun } = {}) {
  const { starts, capability, samePage, ambiguous, unpaired, conflicts, goodValue } = runEvidence(events, id, surface, qaRun);
  return starts.length > 0 && capability === "ok" && !ambiguous && !unpaired.length && !conflicts.length && goodValue
    && openLoads(events.filter(samePage)).length === 0;
}

// Judge every event one website tool page sent. `events` are the raw /api/events items.
export function judgeWeb(tool, events, { qaRun } = {}) {
  return judgePage(tool, events, "web", qaRun);
}

function judgePage(tool, events, surface, qaRun) {
  events = events.map(e => e ?? {});
  const id = tool.id;
  const items = {}, detail = {};
  const set = (item, verdict, why) => {
    items[item] = verdict;
    if (why?.length) detail[item] = [...new Set(why)].slice(0, 12);
  };
  // 1. The real collector's validator, on a copy, stripping only valid audit
  //    transport marks (`probe: "audit"`, and a valid `qa_run` paired with it):
  //    a basic event with any field outside the contract is invalid, not trimmed.
  const rejected = events.filter(e => e.basic !== true || e.surface !== surface || !validRawEvent(e));
  set("valid", events.length && !rejected.length ? "ok" : events.length ? "invalid" : "missing", rejected.map(label));
  const { mine, starts, capability, samePage, ambiguous, ends, successes, unpaired, conflicts, values, goodValue } =
    runEvidence(events, id, surface, qaRun);
  set("tool_opened", mine.some(e => e.event === "tool_opened" && samePage(e)) ? "ok" : "missing");
  set("run_started", !starts.length ? "missing" : ambiguous ? "invalid" : "ok");
  set("capability", capability, capability === "invalid" ? ["capability/snapshot order unverified"] : []);
  set("run_finished", !starts.length || !ends.length ? "missing" : unpaired.length ? "invalid" : "ok",
    unpaired.map(s => "unfinished/" + action(s)));
  const bad = ends.filter(e => !RUN_RESULTS.includes(e.action) || (FAILURE.includes(e.action) && !e.problem));
  const won = successes.size > 0;
  set("outcome", !ends.length ? "missing" : conflicts.length || bad.length || !won ? "invalid" : "ok",
    [...conflicts, ...bad, ...(won ? [] : ends)].map(label));
  set("ttfv", !values.length ? "missing" : goodValue ? "ok" : "invalid", values.map(label));

  const model = usesModel(tool);
  // One page runs one tool, so every model load on it served that tool. Each must say so.
  const loads = events.filter(e => e.event === "model_load" && samePage(e));
  for (const item of MODEL_ITEMS) if (!model) items[item] = "exempt";
  if (model) {
    const stages = new Set(loads.map(e => e.action));
    const elsewhere = loads.filter(e => e.tool !== id);
    const started = new Set(loads.filter(e => e.action === "start").map(e => e.load));
    const orphan = loads.every(e => UUID.test(e.load ?? "")) && loads.some(e => !started.has(e.load));
    const open = openLoads(loads).length > 0;
    const endings = loads.filter(e => LOAD_ENDS.includes(e.action));
    const terminal = new Map(endings.map(e => [e.load, e]));
    const conflicting = endings.some(e => terminal.get(e.load).id !== e.id || terminal.get(e.load).action !== e.action);
    // Preloads and warm runs can share a ready load. If a successful run
    // names a load, readiness of a different load cannot stand in for it.
    const ready = new Set(loads.filter(e => e.action === "ready").map(e => e.load));
    const missing = !stages.has("start") || !stages.has("ready") || orphan || open;
    const wrongLoad = !missing && [...ends, ...values].some(e =>
      samePage(e) && successes.has(e.run) && e.load && !ready.has(e.load));
    set("model_load", missing ? "missing"
      : elsewhere.length || wrongLoad || conflicting ? "invalid" : "ok",
    [...(stages.has("start") ? [] : ["model_load/start"]), ...(stages.has("ready") ? [] : ["model_load/ready"]),
      // A load still open when the page closed: the flow stopped before the model was ready.
      ...(open ? ["model_load/open_at_close"] : []), ...(orphan ? ["model_load/start"] : []),
      ...(conflicting ? ["model_load/conflicting_end"] : []),
      ...(wrongLoad ? ["model_load/reference_not_ready"] : []),
      ...elsewhere.map(e => "tool:" + known(liveTools().map(t => t.id), e.tool))]);
    const field = (item, ok) => {
      if (!loads.length) return set(item, "missing");
      const without = loads.filter(e => !ok(e[item]));
      set(item, without.length ? "missing" : "ok", without.map(e => known(eventSchema.options.model_id, e.model_id) + "/" + action(e)));
    };
    field("load", v => UUID.test(v ?? ""));
    field("backend", v => COMPUTE_BACKENDS.includes(v));
    for (const item of IDENTITY) field(item, v => typeof v === "string" && v.length > 0 && v !== "other");
    const unnamed = ends.filter(e => !COMPUTE_BACKENDS.includes(e.backend) && e.backend !== "none");
    set("run_backend", !ends.length || unnamed.length ? "missing" : "ok",
      unnamed.map(e => label(e) + ":" + (e.backend == null ? "no_backend" : known(eventSchema.options.backend, e.backend))));
  }
  return finish(items, detail);
}

function validRawEvent(e) {
  if (!e || typeof e !== "object") return false;
  const copy = structuredClone(e);
  const audited = Object.hasOwn(copy, "probe");
  if (audited) {
    if (copy.probe !== "audit") return false;
    delete copy.probe;
  }
  if (Object.hasOwn(copy, "qa_run")) {
    if (!audited || !validQaRun(copy.qa_run)) return false;
    delete copy.qa_run;
  }
  return validEvent(copy);
}

// The shared card can start preparing Voice before the host selects a drawer.
// Validate the entire envelope, but never count that load toward another tool.
export function judgeCard(tool, events, { qaRun } = {}) {
  const scoped = events.filter(e => e?.event !== "model_load" || e.tool !== "voice" || tool.id === "voice");
  const { items, detail } = judgePage(tool, scoped, "panel", qaRun);
  if (events.some(e => e?.surface !== "panel" || !e.basic || !validRawEvent(e))) {
    items.valid = "invalid";
    detail.valid ??= ["panel/envelope"];
  }
  return finish(items, detail);
}

// Replay captured requests serially, after the page closes. No live bindings or
// vendor requests. The synthetic release makes an unmarked event detectable.
export async function replayReport(path, captured) {
  const { default: worker } = await import("../../src/worker/index.js");
  const env = { RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", MCP_SESSION_KEY: "ab".repeat(32), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) } };
  const rows = [], jobs = [], previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
    rows.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  try {
    const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
      method: captured.method, body: captured.body,
      headers: { ...captured.headers, "content-length": String(Buffer.byteLength(captured.body)) } }), env,
    { waitUntil: job => jobs.push(job) });
    await Promise.all(jobs);
    return { status: res.status, accepted: Number(res.headers.get("X-Accepted-Events")), stored: rows };
  } finally {
    globalThis.fetch = previous;
  }
}

// Reconcile every browser batch using its original body and content type.
// Only the simulated origin changes. Never add audit headers here: the signed
// card ticket or the website events must carry the run on their own.
export async function replayPage(batches, { surface, qaRun }) {
  const panel = surface === "panel";
  const seen = new Map();
  const counts = { sent: 0, accepted: 0, matched: 0, adoption: 0 };
  let ok = validQaRun(qaRun);
  for (const { path, type, body } of batches) {
    if (path !== (panel ? "/api/panel-events" : "/api/events")) {
      ok = false;
      continue;
    }
    let payload;
    try { payload = JSON.parse(body); }
    catch { ok = false; continue; }
    const events = panel ? payload?.events : payload;
    if (!Array.isArray(events) || !events.length || events.some(e => !e || typeof e !== "object")) {
      ok = false;
      continue;
    }
    for (const e of events) {
      if (seen.has(e.id) && !isDeepStrictEqual(seen.get(e.id), e)) ok = false;
      seen.set(e.id, e);
    }
    const { status, accepted, stored } = await replayReport(path, {
      method: "POST", body, headers: { "content-type": type, origin: panel ? "null" : "https://tooldrawer.app" },
    });
    counts.sent += events.length;
    counts.accepted += accepted;
    if (status !== 202 || accepted !== events.length || stored.length !== events.length) ok = false;
    const pending = new Map(events.map(e => [e?.id, e]));
    for (const { uuid, event, properties: p } of stored) {
      const raw = pending.get(uuid);
      if (!isTestTraffic(p)) counts.adoption++;
      if (raw && isAuditTraffic(p) && p.qa_run === qaRun && p.surface === surface &&
          event === "td_" + raw.event && p.action === raw.action && p.tool === raw.tool && p.run === raw.run) {
        counts.matched++;
        pending.delete(uuid);
      }
    }
  }
  return { ...counts, ok: ok && counts.sent > 0 && counts.matched === counts.sent && counts.adoption === 0 };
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
    return finish(items, detail);
  }
  set("valid", valid ? "ok" : "invalid");
  set("accepted", status === 204 ? "ok" : "invalid", status === 204 ? [] : ["status:" + status]);
  set("command", row.tool === command ? "ok" : "invalid", row.tool === command ? [] : ["tool:mismatch"]);
  const ok = row.ok === true && exit === 0 && !("err_code" in row);
  set("outcome", typeof row.ok !== "boolean" ? "missing" : ok ? "ok" : "invalid",
    ok ? [] : ["ok:" + known([true, false], row.ok), "exit:" + exit,
      ...(row.err_code ? ["err_code:" + known(eventSchema.options.err_code, row.err_code)] : [])]);
  const int = v => Number.isSafeInteger(v) && v >= 0;
  set("durations", row.ms > 0 && int(row.ms) && int(row.download_ms) ? "ok" : "missing",
    ["ms", "download_ms"].filter(k => !int(row[k])));
  set("delivery", ["hits", "attempts", "bytes"].every(k => int(row[k])) ? "ok" : "missing");
  const cohort = { arch: ["x64", "arm64", "other"].includes(row.arch), node_major: int(row.node_major) && row.node_major > 0,
    os_major: int(row.os_major), process: UUID.test(row.process ?? "") };
  set("cohort", Object.values(cohort).every(Boolean) ? "ok" : "missing", Object.keys(cohort).filter(k => !cohort[k]));
  for (const k of IDENTITY) {
    if (!model) items[k] = "exempt";
    else set(k, typeof row[k] === "string" && row[k] && row[k] !== "other" ? "ok" : "missing");
  }
  return finish(items, detail);
}

function finish(items, detail) {
  const gaps = Object.entries(items).filter(([, v]) => v === "missing" || v === "invalid").map(([k]) => k);
  return { items, detail, gaps };
}

export const matrixDir = port => join("dist/telemetry-coverage", String(port));

// Merge one half (web or cli) into dist/telemetry-coverage/<port>/matrix.json.
export function writeMatrix(port, half, rows, extra = {}) {
  const dir = matrixDir(port);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "matrix.json");
  let matrix = { v: MATRIX_VERSION, items: { web: WEB_ITEMS, cli: CLI_ITEMS }, web: {}, cli: {} };
  if (existsSync(file)) {
    try {
      const old = JSON.parse(readFileSync(file, "utf8"));
      if (old.v === MATRIX_VERSION) matrix = { ...matrix, ...(old.card && { card: old.card }), web: old.web ?? {}, cli: old.cli ?? {}, runs: old.runs ?? {} };
    } catch { /* A broken file is replaced. */ }
  }
  if (half === "card" || matrix.card) matrix.items.card = WEB_ITEMS;
  // A repeated port can contain an older full run. Never credit those tools to a fresh subset.
  if (extra.qa_run && extra.qa_run !== matrix.runs?.[half]?.qa_run) matrix[half] = {};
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
      ok: count("ok"), missing: count("missing"), invalid: count("invalid"), exempt: count("exempt") };
  };
  return { web: half(matrix.web), cli: half(matrix.cli), ...(matrix.card && { card: half(matrix.card) }) };
}

// One score per tool (gaps must be zero) and one per half. Appends to dist/scores/<commit>.jsonl.
export function writeScores(half, rows, { run_id, wall_ms } = {}) {
  const records = [];
  const prefix = half === "web" ? "" : half + ".";
  for (const [id, row] of Object.entries(rows)) {
    records.push(score({ check: CHECK, tool: prefix + id, metric: "missing_items", value: row.gaps.length, unit: "count",
      better: "lower", threshold: { op: "<=", value: 0 }, run_id }));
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
    lines.push((row.gaps.length ? "GAP " : "ok  ") + (half === "web" ? "" : half + ".") + id +
      (gaps.length ? ": " + gaps.join(", ") : ""));
  }
  return lines.join("\n");
}
