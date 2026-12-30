// How a panel run ended, told to the chat that opened the panel.
// The outcome holds fixed labels only: never the person's text, files, file
// names, transcripts or error messages. Sending the result itself stays an
// explicit Send to chat. Hosts without ui/update-model-context get nothing.
import { classifyError, ERROR_CODES, ERROR_STAGES, RUN_MARK_STAGES } from "../telemetry/vocab.js";
import { privacySignal } from "../telemetry/basic.js";

export const OUTCOME_STATUSES = ["ok", "failed", "cancelled"];
export const MS_BANDS = ["under_1s", "1_5s", "5_30s", "30s_2m", "2_10m", "over_10m"];
export const OUTPUT_KINDS = ["text", "audio", "image", "video", "file", "none"];
// Where a failed run stopped: an error stage, or the last stage the run reached.
export const OUTCOME_STAGES = [...ERROR_STAGES, ...RUN_MARK_STAGES];
// The key the outcome uses in structuredContent and _meta.
export const OUTCOME_KEY = "tooldrawer_run";
export const OUTCOME_META = "tooldrawer/run-outcome";

// One short line for the panel's privacy notes.
export const OUTCOME_NOTICE = "When a run ends, this card can tell the chat whether it worked, roughly how long it took and whether you saved it. Never your text, files or results. Turning off Card diagnostics stops this too.";

const LABEL = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CODES = new Set(ERROR_CODES);
const STAGES = new Set(OUTCOME_STAGES);
const KINDS = new Set(OUTPUT_KINDS);
// run_finished actions (src/worker/event-schema.js) to the three statuses.
const STATUS = {
  __proto__: null,
  ready: "ok", step_complete: "ok", empty: "ok",
  cancelled: "cancelled",
  failed: "failed", timeout: "failed", blocked: "failed",
};
// Tools whose own panels always produce one kind of result.
const KIND_BY_TOOL = { __proto__: null, voice: "audio", transcribe: "text" };
// A saved blob's MIME family to an output kind.
const KIND_BY_FORMAT = { __proto__: null, audio: "audio", video: "video", image: "image", text: "text", application: "file", other: "file" };

export function msBand(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return undefined;
  return ms < 1000 ? "under_1s" : ms < 5000 ? "1_5s" : ms < 30000 ? "5_30s" :
    ms < 120000 ? "30s_2m" : ms < 600000 ? "2_10m" : "over_10m";
}

export const outputKindFor = (format) => KIND_BY_FORMAT[format];

// Build the outcome from what metrics.begin() saw. Anything that is not a
// known label is dropped, so a stray sentence or file name can never pass.
// `known` names the panel's tool ids, so only a real tool id is ever told.
export function buildOutcome({ tool, result, ms, info, err, saved = false, outputKind, known } = {}) {
  const status = typeof result === "string" ? STATUS[result] : undefined;
  if (typeof tool !== "string" || !LABEL.test(tool) || !status) return null;
  if (typeof known === "function" && !known(tool)) return null;
  const outcome = { tool, status };
  if (status === "failed") {
    let code = err == null ? undefined : classifyError(err);
    if (!code || code === "unknown") code = result === "timeout" ? "timeout" : result === "blocked" ? "sandbox_blocked" : code;
    if (CODES.has(code)) outcome.err_code = code;
    const stage = info?.stage;
    if (typeof stage === "string" && STAGES.has(stage)) outcome.stage = stage;
  }
  outcome.ms_band = msBand(ms) ?? "under_1s";
  const kind = result === "empty" ? "none" : outputKind ?? KIND_BY_TOOL[tool];
  if (status === "ok" && KINDS.has(kind)) outcome.output_kind = kind;
  outcome.saved = saved === true || saved === "yes" ? "yes" : "no";
  return outcome;
}

// A fixed sentence for hosts that only take text context. Built from the
// labels above, never from anything the person supplied.
export function outcomeText(o) {
  const head = `ToolDrawer ${o.tool} run ${o.status === "ok" ? "finished" : o.status}`;
  const parts = [`time ${o.ms_band}`];
  if (o.err_code) parts.push(`error ${o.err_code}`);
  if (o.stage) parts.push(`stage ${o.stage}`);
  if (o.output_kind) parts.push(`output ${o.output_kind}`);
  parts.push(`saved ${o.saved}`);
  return `${head} (${parts.join(", ")}). The result stays in the panel unless the person sends it.`;
}

// Merge an outcome into the model context the panel already holds. A host
// keeps one context per panel and each update replaces it, so an earlier
// explicit share (already in the chat) is kept beside the outcome.
export function outcomeContext(o, formats, shared) {
  if (!o || !(formats?.text || formats?.structuredContent)) return null;
  const params = { _meta: { [OUTCOME_META]: true } };
  if (formats.text) params.content = [...(Array.isArray(shared?.content) ? shared.content : []), { type: "text", text: outcomeText(o) }];
  if (formats.structuredContent) params.structuredContent = { ...(shared?.structuredContent || {}), [OUTCOME_KEY]: o };
  return params;
}

// ---- Tracker. One latest outcome per panel; deliveries coalesce briefly. ----
let sink = null;
let known = null;
let latest = null;
// Local only. A restored take can differ from the last run the chat heard about.
let latestRun;
let sentKey = "";
let timer = null;
let pendingShares = 0;
const DELAY = 250;

export function setOutcomeSink(fn, { isTool } = {}) {
  sink = typeof fn === "function" ? fn : null;
  known = typeof isTool === "function" ? isTool : null;
}

function deliver() {
  timer = null;
  if (!sink || !latest || pendingShares) return;
  // Privacy can change during the delay or while Send to chat is pending.
  if (privacySignal()) return cancelOutcomes();
  const key = JSON.stringify(latest);
  if (key === sentKey) return;
  sentKey = key;
  try { Promise.resolve(sink(latest)).catch(() => {}); } catch {}
}

// The host keeps one context per panel. A save or another run can finish
// before Send does. Wait for the host's decision before replacing its context.
export function holdOutcomes() {
  pendingShares++;
  return () => {
    pendingShares--;
    if (!pendingShares && !timer) deliver();
  };
}

function schedule() {
  if (!sink) return;
  clearTimeout(timer);
  timer = setTimeout(deliver, DELAY);
}

// Called by metrics.begin() when a run ends. In a card, only while Card diagnostics is on.
export function runEnded(tool, result, { ms, info, err, run } = {}) {
  try {
    const o = buildOutcome({ tool, result, ms, info, err, known });
    if (!o) return;
    latest = o;
    latestRun = run;
    schedule();
  } catch {}
}

// Called when a save of this tool's result completed (browser or host save).
export function resultSaved(tool, format, expected = latest, run) {
  // Identity also protects cards without a reporting ticket or run IDs.
  if (latest !== expected || latestRun !== run) return;
  try {
    if (!latest || latest.tool !== tool || latest.status !== "ok" || latest.saved === "yes") return;
    const kind = latest.output_kind ?? outputKindFor(format);
    latest = { ...latest, ...(kind && kind !== "none" ? { output_kind: kind } : {}), saved: "yes" };
    schedule();
  } catch {}
}

export const latestOutcome = () => latest;

// Cancel any pending outcome delivery and forget the latest outcome, e.g. when
// the person turns Card diagnostics off. Keeps the sink wired in case they turn
// diagnostics back on later.
export function cancelOutcomes() {
  clearTimeout(timer);
  timer = null;
  latest = null;
  latestRun = undefined;
  sentKey = "";
}

// Tests only.
export function resetOutcomes() {
  cancelOutcomes();
  pendingShares = 0;
  sink = null;
  known = null;
}
