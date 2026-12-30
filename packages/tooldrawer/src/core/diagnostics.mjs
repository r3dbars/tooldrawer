import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { getCacheDir } from "./cache-dir.mjs";
import { inputError } from "./errors.mjs";
import { errorCode } from "./reasons.mjs";
import { FALLBACK_REASONS } from "../shared/fallback.js";
import { modelIdentity } from "./model-identity.mjs";
import { failedStage, noteStage, step, trackStages } from "./stage.mjs";

// Cohort labels for every row: CPU architecture, Node major, OS major (the
// kernel's major version, e.g. 24 on macOS 15) and one random ID made fresh
// for this process, so the rows of one CLI run or one stdio MCP server group
// together. Never stored, never reused by the next process.
const PROCESS_ID = randomUUID();
const major = v => {
  const n = Number.parseInt(String(v), 10);
  return Number.isSafeInteger(n) && n >= 0 && n <= 999 ? n : 0;
};
export function cohort() {
  return {
    arch: ["x64", "arm64"].includes(process.arch) ? process.arch : "other",
    node_major: major(process.versions?.node),
    os_major: major((() => { try { return release(); } catch { return ""; } })()),
    process: PROCESS_ID,
  };
}

const active = new AsyncLocalStorage();
// Every model file one command looked up, whether or not reporting is on, so
// its --json result can say where the model came from and why it fell back.
const delivery = new AsyncLocalStorage();
const SOURCES = ["cache", "compact-cache", "compact", "network"];
const agents = new Map([
  ["claude-code","claude-code"], ["claude-ai","claude"], ["codex","codex"],
  ["codex-mcp-client","codex"], ["cursor","cursor"], ["gemini-cli","gemini"],
  ["gemini cli","gemini"], ["gemini-cli-mcp-client","gemini"],
  ["vscode","vscode"], ["windsurf","windsurf"],
  ["openclaw","openclaw"], ["openclaw-bundle-mcp","openclaw"], ["t3","t3"],
]);

// `asset`: which manifest model and file the lookup is for ({key, file}), so
// the diagnostics row can name the model that ran (noteModel).
export async function assetLookup(fn, args, asset) {
  let result;
  try {
    result = await step("model_fetch", () => fn(...args));
  } catch (err) {
    noteFallbacks(err?.fallbacks);
    throw err;
  }
  if (result.cached && active.getStore()) active.getStore().hits++;
  if (asset) noteModel(modelIdentity(asset.key, asset.file, result.source, asset.engine));
  const assets = delivery.getStore();
  if (assets && SOURCES.includes(result.source)) assets.push({ source: result.source, bytes: result.bytes?.length ?? 0 });
  noteFallbacks(result.fallbacks);
  return result;
}

export function noteFallbacks(list) {
  if (!Array.isArray(list) || !list.length) return;
  const assets = delivery.getStore();
  if (assets) assets.fallbacks.push(...list);
  const row = active.getStore();
  const reason = list[0]?.reason;
  if (row && !row.fallback_reason && FALLBACK_REASONS.includes(reason)) row.fallback_reason = reason;
}

// Which model the command ran: model_rev, model_variant and runtime of the
// largest model file it loaded (weights over tokenizer or voice files).
const modelSize = new WeakMap();
export function noteModel(identity) {
  const row = active.getStore();
  if (!row || !identity) return;
  const { bytes = 0, ...labels } = identity;
  const files = delivery.getStore();
  if (files) files.modelBytes = Math.max(files.modelBytes ?? 0, bytes);
  const size = modelSize.get(row);
  if (size >= bytes) {
    // A verified file can be used by more than one engine. Keep the first
    // engine that ran it, even if a query later uses a second one.
    if (size === bytes && labels.model_rev && labels.model_rev === row.model_rev &&
        labels.model_variant === row.model_variant && !row.runtime && labels.runtime) row.runtime = labels.runtime;
    return;
  }
  // A smaller model may already have run in an earlier batch step.
  confirmedRuntime.delete(row);
  modelSize.set(row, bytes);
  for (const k of ["model_rev", "model_variant", "runtime"]) {
    if (labels[k]) row[k] = labels[k];
    else delete row[k];
  }
}

// Looking up a model names the engine expected to run it. A failed run names
// that engine only if the model had started to run.
const confirmedRuntime = new WeakSet();
function runStages(row) {
  return { onInference() {
    // Each batch step has its own model lookups. A smaller model that ran in
    // one step says nothing about a larger one that failed to load in another.
    const files = delivery.getStore();
    if (!files || files.modelBytes === modelSize.get(row)) confirmedRuntime.add(row);
  } };
}
const runtimeUnconfirmed = (row, code) =>
  modelSize.has(row) && !confirmedRuntime.has(row) && code !== "inference_failed";

// Run one command with its own record of model lookups.
export function trackDelivery(run) {
  return delivery.run(Object.assign([], { fallbacks: [] }), run);
}

// `source`: where the largest model file this command used came from (cache,
// compact-cache, compact or network). `fallbacks`: each switch from one
// download path to the next, as {from, to, reason} fixed labels. Empty when
// the command used no model files.
export function deliveryFields({ failed = false } = {}) {
  const assets = delivery.getStore();
  if (!assets || (!assets.length && !assets.fallbacks.length)) return {};
  const fallbacks = assets.fallbacks.map(({ from, to, reason }) => ({ from, to, reason }));
  if (failed) return fallbacks.length ? { fallbacks } : {};
  const largest = assets.reduce((a, b) => (b.bytes > a.bytes ? b : a), assets[0]);
  return largest ? { source: largest.source, fallbacks } : { fallbacks };
}

// A command failed: keep its fixed code and step for the diagnostics row.
export function noteFailure(err) {
  const row = active.getStore();
  if (row && !row.err_code) row.err_code = errorCode(err);
  noteStage(failedStage(err));
}

// Edit Video works inside a browser page, where no step here can follow it. Its
// page reports a fixed code, and these codes each belong to one step.
const STAGE_OF_CODE = {
  too_large: "input_read", decode_failed: "input_read", encode_failed: "output", inference_failed: "model_infer",
  session_failed: "model_session", wasm_compile: "model_session", wasm_unsupported: "model_session",
};

// A batch ends normally even when files failed. Its one report names the first
// failure's fixed code and step, whatever ran after it, and never the file.
export function noteFirstFailure(err) {
  const row = active.getStore();
  if (!row) return;
  row.err_code = errorCode(err);
  noteStage(failedStage(err) ?? STAGE_OF_CODE[row.err_code] ?? "run");
}

// The MCP server's tools run in a child process. The child collects what a
// report needs without sending anything, and the server adds it to the one
// report it sends for the call.
export async function collect(run) {
  const row = {hits:0, attempts:0, bytes:0, download_ms:0}, steps = runStages(row);
  try {
    const result = await active.run(row, () => trackStages(steps, run));
    if (row.err_code && runtimeUnconfirmed(row, row.err_code)) delete row.runtime;
    return {result, notes:{row, ...(row.err_code && {stage:steps.stage})}};
  } catch (err) {
    row.err_code = errorCode(err);
    if (runtimeUnconfirmed(row, row.err_code)) delete row.runtime;
    const {name, message, stack, ...rest} = err ?? {};
    return {error:JSON.parse(JSON.stringify({...rest, name, message:message ?? String(err)})), notes:{row, stage:failedStage(err) ?? steps.stage}};
  }
}
export function absorb({row, stage}) {
  if (active.getStore()) Object.assign(active.getStore(), row);
  noteStage(stage);
}

export async function download(fn, args) {
  const stats = active.getStore();
  if (!stats) return fn(...args);
  const start = performance.now();
  stats.attempts++;
  try {
    const result = await fn(...args);
    stats.bytes += result.transfer?.wireBytes ?? result.bytes.length;
    return result;
  } finally {
    stats.download_ms += Math.round(performance.now() - start);
  }
}

// Coarse return band, as on the website's opted-in reports. Only the UTC day
// number of the last reported run is kept, in the cache directory. No ID.
const DAY_MS = 86400000;
export const REPORT_DAY_FILE = "report-day";
export async function returnBand(dir = getCacheDir(), now = Date.now(), audit = false) {
  const today = Math.floor(now / DAY_MS);
  const file = join(dir, audit ? "report-day-audit" : REPORT_DAY_FILE);
  let band;
  try {
    const raw = (await readFile(file, "utf8")).trim();
    const gap = /^\d{1,9}$/.test(raw) ? today - Number(raw) : NaN;
    band = !(gap >= 0) ? "unknown" : gap === 0 ? "same_day" : gap <= 7 ? "week" : gap <= 30 ? "month" : "later";
  } catch (err) {
    band = err?.code === "ENOENT" ? "first" : "unknown";
  }
  try {
    await mkdir(dir, {recursive:true});
    await writeFile(file, String(today), {mode:0o600});
  } catch { /* A read-only cache only loses the band. */ }
  return band;
}

// QA audit mode: a test runner that turns diagnostics on and sets TOOLDRAWER_QA_RUN to a
// run id in this exact format (src/telemetry/qa-run.js in the ToolDrawer repo)
// sends its reports as audit rows for that run, kept out of usage counts.
let processAuditRun;
const QA_RUN_RE = /^[a-z0-9]{10}(?:-[a-z0-9]{2,16})?$/;
export const qaRun = () => QA_RUN_RE.test(process.env.TOOLDRAWER_QA_RUN || "") ? process.env.TOOLDRAWER_QA_RUN : undefined;

// Only for requests to tooldrawer.app. A malformed test label must never
// turn a probe into a usage report or put free text into a header.
export function qaHeaders() {
  const audit = process.env.TOOLDRAWER_DIAGNOSTICS === "audit";
  if (!audit && process.env.TOOLDRAWER_QA_RUN === undefined &&
      process.env.QA_RUN === undefined && !process.env.NODE_TEST_CONTEXT) return {};
  const run = qaRun() ?? (audit ? processAuditRun ??= randomUUID().replaceAll("-", "").slice(0, 10) : undefined);
  return {"X-ToolDrawer-Probe":"audit", ...(run ? {"X-ToolDrawer-QA-Run":run} : {})};
}

// Runs whose report has not gone out yet. A process that is about to exit
// reports them first, as cancelled unless it says otherwise. Returns undefined when there is nothing to
// send, so with reporting off an exit is never delayed.
const cliReports = new Set();
export function reportStopped(code = "cancelled", open = cliReports) {
  return open.size ? Promise.all([...open].map(send => send(code))) : undefined;
}

// A call refused before its tool ran: a fixed code, never the arguments.
export async function reportRejected(tool, version, client, offline, open) {
  await measure(tool, version, client, offline, async () => { throw inputError("Refused."); }, open).catch(() => {});
}

export async function measure(tool, version, client, offline, run, open = cliReports) {
  const mode = process.env.TOOLDRAWER_DIAGNOSTICS;
  if (offline || /^(1|true)$/i.test(process.env.DO_NOT_TRACK?.trim()) || !["1","lab","audit"].includes(mode)) return run();
  // Take the environment once, before a long-running job can change it.
  const headers = qaHeaders();
  const audit = headers["X-ToolDrawer-QA-Run"];
  const start = performance.now();
  const row = {tool, version, surface:client === null ? "cli" : "stdio",
    agent:client === null ? "terminal" : agents.get(String(client).toLowerCase()) || "other",
    os:["linux","darwin","win32"].includes(process.platform) ? process.platform : "other",
    hits:0, attempts:0, bytes:0, download_ms:0, ok:false, ...cohort()};
  const steps = runStages(row);
  let sent;
  const send = stopped => sent ??= sendRow(row, steps, { mode, headers, audit, start, stopped });
  open.add(send);
  try {
    const result = await active.run(row, () => trackStages(steps, run));
    row.ok = typeof result === "number" ? result === 0 : !result?.isError && result?.structuredContent?.ok !== false;
    return result;
  } catch (err) {
    row.err_code ??= errorCode(err);
    steps.stage = failedStage(err) ?? steps.stage;
    throw err;
  } finally {
    await send();
    open.delete(send);
  }
}

async function sendRow(live, steps, { mode, headers, audit, start, stopped }) {
  // A stopped job can still change its own row while this one is on its way.
  const row = {...live};
  if (stopped) {
    row.ok = false;
    row.err_code ??= stopped;
  }
  row.ms = Math.round(performance.now() - start);
  // A failed run always names a fixed code and the step it failed in; a
  // successful one names neither.
  if (row.ok) delete row.err_code;
  else {
    row.err_code ??= "unknown";
    if (runtimeUnconfirmed(live, row.err_code)) delete row.runtime;
    row.stage = steps.stage ?? STAGE_OF_CODE[row.err_code] ?? "run";
  }
  // A batch can load thousands of assets. Keep the collector's existing bounds.
  if (row.tool === "batch") {
    row.hits = Math.min(row.hits, 1000);
    row.attempts = Math.min(row.attempts, 1000);
    row.bytes = Math.min(row.bytes, 2 ** 32);
    row.download_ms = Math.min(row.download_ms, 86400000);
    row.ms = Math.min(row.ms, 86400000);
  }
  try {
    row.return_band = await returnBand(getCacheDir(), Date.now(), !!headers["X-ToolDrawer-Probe"] || mode === "lab").catch(() => "unknown");
    const body = JSON.stringify(row);
    if (mode === "lab") {
      const directory = join(homedir(), ".local/share/tooldrawer-qa");
      await mkdir(directory, {recursive:true, mode:0o700});
      await appendFile(join(directory, "cli-lab.jsonl"),
        JSON.stringify({...row, at: Date.now(), ...(audit ? {qa_run: audit} : {})})+"\n", {mode:0o600});
    } else {
      await fetch("https://tooldrawer.app/api/local-events", {method:"POST", body,
        headers:{"Content-Type":"application/json", ...headers},
        redirect:"error",signal:AbortSignal.timeout(1200)});
    }
  } catch { /* Diagnostics must never change tool output or exit status. */ }
}

const CHECK_STATUSES = new Set(["ok", "warn", "fail", "skipped"]);
const DISK_BANDS = new Set(["under_1gb", "1_5gb", "5_20gb", "over_20gb", "unknown"]);
const CHROME_STATES = new Set(["ready", "missing", "no_mp4", "failed", "unknown", "skipped"]);
const pick = (value, allowed, fallback) => allowed.has(value) ? value : fallback;

// Fixed labels from a `tooldrawer doctor` report. Counts and enums only: never a
// cache path, file name, host, version string or hint. Doctor itself does not
// send this; it is the shape a diagnostics row may carry if reporting is on.
export function doctorTelemetry(report = {}) {
  const checks = report.checks && typeof report.checks === "object" ? report.checks : {};
  const tools = Array.isArray(report.tools) ? report.tools : [];
  const count = status => tools.reduce((n, tool) => n + (tool?.status === status ? 1 : 0), 0);
  return {
    tool: "doctor",
    ok: report.ok === true,
    node: pick(checks.node?.status, CHECK_STATUSES, "skipped"),
    platform: pick(checks.platform?.status, CHECK_STATUSES, "skipped"),
    cache: pick(checks.cache?.status, CHECK_STATUSES, "skipped"),
    disk: pick(checks.disk?.free_band, DISK_BANDS, "unknown"),
    chrome: pick(checks.video?.chrome, CHROME_STATES, "unknown"),
    ffmpeg: pick(checks.ffmpeg?.status, CHECK_STATUSES, "skipped"),
    models: pick(checks.models?.status, CHECK_STATUSES, "skipped"),
    tools_ready: count("ready"),
    tools_download: count("needs-model-download"),
    tools_degraded: count("degraded"),
    tools_unavailable: count("unavailable"),
    ...cohort(),
  };
}
