// Every event, action and field the collector accepts, and the checks that
// enforce them. observability.js runs the checks and delivers what passes.
import { TOOLS_CATALOG } from "./catalog.js";
import { imageGenerator } from "../tools/image-generator-meta.js";
import { intentCategories } from "../tools/intent-category.js";
import {
  ERROR_NAMES, ERROR_CODES, ERROR_STAGES, ERROR_SITES, MODEL_STAGES, MODEL_IDS,
  MODEL_REV_LABELS, MODEL_VARIANTS, RUNTIMES, PANEL_ACTIONS, PANEL_MODES, HOST_APPS, GPU_VENDORS,
  VOICE_IDS, BACKENDS, ASSET_KINDS, TRANSFER_KINDS, COMPACT_OUTCOMES, TTFV_STAGES, INPUT_KINDS,
  FALLBACK_REASONS, CAPABILITY_ACTIONS, CPU_REASONS, GPU_LIMIT_BANDS, GPU_PROBES, STORAGE_BANDS,
  ACTIVE_RUN_STAGES, RUN_MARK_STAGES, NAV_TYPES, ELAPSED_BANDS, REF_CATS, VIA_LABELS, CALL_LINKS,
} from "../telemetry/vocab.js";
import { validRunFields } from "../telemetry/run-schema.js";
import { CLIENTS } from "../telemetry/client.js";
import { CONTROLS, CONTROL_SET } from "../telemetry/controls/index.js";
import { BASIC_ENTRY, BASIC_ENTRY_EVENTS, BASIC_FIELD_SET, BASIC_LINK_EVENTS, CALL_LINK_EVENTS, basicEvent } from "../telemetry/basic.js";

export const live = TOOLS_CATALOG.filter((t) => t.status === "live");
export const ids = new Set(["home", ...live.map((t) => t.id)]);

// Detailed, opt-in gestures. Nothing here accepts a label from the DOM.
export const audioControls = {
  voice: ["voices_opened", "voice_changed", "audition", "samples_opened", "sample_chosen",
    "sample_undone", "edit_opened", "text_edited", "options_opened", "model_auto", "model_small",
    "model_fast", "model_changed", "speed", "sentence_jump"],
  transcribe: ["pick_file", "pick_cancel", "file_unsupported", "record_stop", "record_keep", "record_discard",
    "mic_cancel", "take_discard", "play", "pause", "end", "seek", "share"],
  "clean-audio": ["pick_file", "start_over", "play", "pause", "end", "seek", "more_opened",
    "compare_original", "compare_clean", "compare_shortened", "shorten", "undo_shorten",
    "save_original", "save_clean", "save_shortened", "transcribe_original", "transcribe_clean", "transcribe_shortened"],
  "remove-music": ["play", "pause", "end", "seek", "more_opened",
    "compare_voice", "compare_original", "compare_music", "save_voice", "save_music"],
};
const actions = {
  audio_control: [...new Set(Object.values(audioControls).flat())],
  quality: ["checked"],
  feedback: ["helpful", "unhelpful"],
  artifact: ["restored"],
  page_viewed: ["home", "app", "panel", "tools", "docs", "support", "terms", "privacy", "pro"],
  voice_load: ["loading", "compressed", "buffered", "progress", "ready", "load_failed", "cancelled"],
  interaction: ["file_picked", "file_dropped", "paste", "edited", "option_changed", "button", "link", "expanded", "collapsed"],
  lifecycle: ["hidden", "visible", "offline", "online", "exit", "restored", "storage_blocked"],
  action_taken: [
    "handoff", "tool_card", "copied", "copy_failed", "search_empty", "search_hit",
    "cache_clear", "cache_failed", "favorite", "unfavorite", "recent_clear", "library_filter",
    "mic_request", "mic_started", "mic_denied", "mic_unavailable", "mic_timeout", "mic_capture", "picker_cancel",
  ],
  host: [
    "connected",
    "failed",
    "input",
    "result",
    "cancel",
    "closed",
    "context_sent",
    "context_failed",
    "launch_failed",
    "busy",
    "stale",
    "unchanged",
    "linked",
  ],
  tool_opened: ["route", "switch", "host", "library"],
  run_started: ["sample", "file", "mic", "script", "step", "paste", "prefill"],
  run_finished: ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"],
  // A run still active when the page was hidden or closed (action: last
  // stage), and one the next load found unfinished and unclosed (action: how
  // that page loaded). See src/ui/run-marker.js.
  run_hidden: ACTIVE_RUN_STAGES,
  run_closed: ACTIVE_RUN_STAGES,
  run_interrupted: NAV_TYPES,
  export: [
    "requested",
    "browser_started",
    "host_confirmed",
    "unconfirmed",
    "declined",
    "failed",
    "timeout",
    "unsupported",
    "dialog_opened",
    "approved",
    "host_requested",
  ],
  playback: ["started", "blocked", "paused", "resumed", "replayed", "seek", "speed", "ended", "stalled", "recovered", "interrupted"],
  issue: ["script", "promise", "recording_interrupted"],
  // Where a failure happened, with a fixed name and reason. See src/telemetry/vocab.js.
  error: ERROR_STAGES,
  // Model loading milestones with per-stage timings.
  model_load: MODEL_STAGES,
  // Panel lifecycle: mount, host handshake, mode and backend.
  panel: PANEL_ACTIONS,
  // Detailed-only gestures named by fixed per-area IDs in src/telemetry/controls.
  control: CONTROLS,
  // Time to first value: input to the first useful result, one per input.
  ttfv: TTFV_STAGES,
  // Device capability bands: one snapshot, one adapter summary, backend choices.
  capability: CAPABILITY_ACTIONS,
};
const options = {
  intent: intentCategories,
  check: [
    "find_moments_results",
    "identify_speakers_results",
    "remove_music_results",
    "reframe_video_results",
    "add_captions_results",
    "edit_video_results",
    "clean_audio_output", "upscale_invalid_detail", "cutout_images", "cutout_holes",
  ],
  error: ["busy", "other"],
  experiment: ["voice_startup"],
  variant: ["control", "treatment"],
  return_band: ["first", "same_day", "week", "month", "later", "unknown"],
  // How a website visit arrived, on page_viewed only (see entryMisplaced).
  ref_cat: REF_CATS,
  via: VIA_LABELS,
  // What was copied, or which filter of the tool list was picked.
  target: ["script", "result", "code", "mcp", "all", "favorites", "recent"],
  browser: ["chrome", "safari", "firefox", "edge", "other"],
  device_class: ["iphone","ipad","android","computer","other"],
  direction: ["forward","backward"],
  // Compact Kokoro weights: used, cached (served from browser storage), or why the original was downloaded.
  compact: COMPACT_OUTCOMES,
  // Why a load switched to a backup host, file or backend. See src/telemetry/fallback.js.
  fallback_reason: FALLBACK_REASONS,
  platform: ["mac", "windows", "ios", "android", "linux", "other"],
  surface: ["web", "panel"],
  edition: ["full", "focused"],
  client: CLIENTS,
  model: ["device", "auto", "fast", "small", "quick", "phonon", "recording", "cached", "moonshine", "other"],
  requested: ["auto", "fast", "small", "quick", "phonon", "recording"],
  execution: ["main", "worker", "bridge", "unknown"],
  player: ["device", "media", "stream", "web_audio"],
  backend: BACKENDS,
  stage: RUN_MARK_STAGES,
  problem: ["compile", "abort", "quota", "security", "timeout", "network", "unknown", "encoding", "permission"],
  format: ["audio", "video", "image", "text", "application", "other"],
  err_name: ERROR_NAMES,
  err_code: ERROR_CODES,
  // Which catch site in our own code reported an error (fixed ids).
  err_site: ERROR_SITES,
  model_id: MODEL_IDS,
  mode: PANEL_MODES,
  host_app: HOST_APPS,
  gpu_vendor: GPU_VENDORS,
  voice_id: VOICE_IDS,
  // Which model file and how it arrived (model_load and error events).
  asset: ASSET_KINDS,
  transfer: TRANSFER_KINDS,
  ttfv_stage: TTFV_STAGES,
  input_kind: INPUT_KINDS,
  // Exactly which pinned model file, weight variant and library version ran a
  // load. Generated labels only (src/telemetry/model-labels.js).
  model_rev: MODEL_REV_LABELS,
  model_variant: MODEL_VARIANTS,
  runtime: RUNTIMES,
  elapsed_band: ELAPSED_BANDS,
  // Why a card's run_started does or does not carry the server's call ID.
  call_link: CALL_LINKS,
  // td_capability bands and reasons.
  cpu_reason: CPU_REASONS,
  gpu_buf: GPU_LIMIT_BANDS,
  gpu_bind: GPU_LIMIT_BANDS,
  gpu_probe: GPU_PROBES,
  storage_band: STORAGE_BANDS,
};
const binary = new Set([
  "basic",
  "save_only", "hidden", "edited", "regenerated", "retry", "silent", "mirror_fallback",
  "gpu",
  "fallback",
  "worker",
  "isolated",
  "cache",
  "share",
  "download",
  "touch",
  "warm",
  "sample",
  "saveData",
  "on", "drag", "online", "webview", "debug",
  // td_capability flags.
  "wasm_simd", "wasm_threads", "sab", "persisted", "rec_audio",
  "gpu_adapter", "gpu_fallback", "gpu_f16", "gpu_subgroups",
  // No longer sent. Pages and cards from 0.9.0 and earlier still send them, and
  // an unknown field drops their whole report. Remove after the next release.
  "rec_mp4", "rec_webm", "canvas_stream",
]);
const numeric = {
  items: 1000000, issues: 1000000, rank: 1000, words: 1000000, cues: 1000000, status: 599,
  heap_pct: 100, long_tasks: 100, blocked_ms: 600000, read_ms: 86400000, decode_ms: 86400000,
  import_ms: 86400000, init_ms: 86400000, load_ms: 86400000, download_ms: 86400000, verify_ms: 86400000, encode_ms: 86400000, transfer_kb: 10000000, threads: 64,
  ms: 86400000,
  compute_ms: 86400000,
  first_ms: 86400000,
  audio_s: 86400,
  processed_s: 86400,
  chunks: 10000,
  empty: 10000,
  reused: 10000,
  mb: 10000,
  cores: 16,
  ram: 16,
  width: 12,
  bytes_mb: 1024,
  major: 9999,
  files: 1000,
  matches: 1000,
  processed_ms: 86400000,
  elapsed_ms: 86400000, generation_pct: 1000000,
  rate_pct: 200, position_s: 86400, jump_s: 86400,
  mount_ms: 86400000, ttfb_ms: 86400000,
  load_pct: 100, seq: 1000000000,
  missing_events: 10000, stalls: 10000, stall_ms: 86400000,
  fetch_ms: 86400000, session_ms: 86400000, first_infer_ms: 86400000, handshake_ms: 86400000, drag_ms: 86400000,
  attempt: 10, os_major: 99, index: 100000, count: 1000000,
  chars: 1000000, chars_added: 1000000, chars_removed: 1000000,
  ttfv_ms: 86400000, gaps: 100000, gap_ms: 86400000, gap_max_ms: 86400000,
};

// The type comes first: test() would read [uuid] as uuid.
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isUuidV4 = (s) => typeof s === "string" && UUID_V4.test(s);
const isAppBuild = (s) => typeof s === "string" && /^[0-9a-f]{12}$/.test(s);

const actionSets = new Map();
const runRequiredEvents = new Set(["voice_load", "feedback", "quality", "artifact"]);
for (const [ev, list] of Object.entries(actions)) {
  actionSets.set(ev, new Set(list));
  if (ev.startsWith("run_")) runRequiredEvents.add(ev);
}
// Share the merged control set so validation and the vocabulary never drift.
actionSets.set("control", CONTROL_SET);

const RULE_SKIP = 0;
const RULE_UUID = -1;
const RULE_CALL_ID = -2;
const RULE_APP_BUILD = -3;
const RULE_BINARY = -4;

const fieldRules = new Map();
// mcp_family and qa_run have no rule: the collector sets them, a page may not.
for (const [key, list] of Object.entries(options)) {
  fieldRules.set(key, new Set(list));
}
for (const [key, max] of Object.entries(numeric)) {
  fieldRules.set(key, max);
}
for (const key of binary) {
  fieldRules.set(key, RULE_BINARY);
}
fieldRules.set("app_build", RULE_APP_BUILD);
fieldRules.set("view_id", RULE_UUID);
fieldRules.set("run", RULE_UUID);
fieldRules.set("workflow", RULE_UUID);
fieldRules.set("retry_of", RULE_UUID);
fieldRules.set("call_id", RULE_CALL_ID);
// A random ID for one model load, shared by its stages and the tool's runs.
fieldRules.set("load", RULE_UUID);
// Validated upfront before the own-key loop:
fieldRules.set("event", RULE_SKIP);
fieldRules.set("action", RULE_SKIP);
fieldRules.set("tool", RULE_SKIP);
fieldRules.set("surface", RULE_SKIP);
fieldRules.set("edition", RULE_SKIP);
fieldRules.set("visit", RULE_SKIP);
fieldRules.set("id", RULE_SKIP);

export const eventSchema = {actions, options, binary, numeric};

// Every field the collector accepts, with the kind of value its rule allows:
// `enum` (a fixed list in eventSchema.options), `number` (a bounded integer),
// `flag` (a boolean), `id` (a random UUID or the 12-hex app build) or
// `envelope` (event, action, tool,
// surface, edition, visit and id, checked first from fixed lists or as UUIDs).
// A rule of any other kind reads `unclassified`, and the privacy canary
// (tests/telemetry-privacy-canary.test.mjs) refuses it until it is classified.
export function schemaFields() {
  const out = {};
  for (const [key, rule] of fieldRules) {
    out[key] = rule instanceof Set ? "enum"
      : typeof rule !== "number" ? "unclassified"
      : rule > 0 ? "number"
      : rule === RULE_BINARY ? "flag"
      : rule === RULE_UUID || rule === RULE_CALL_ID || rule === RULE_APP_BUILD ? "id"
      : rule === RULE_SKIP ? "envelope"
      : "unclassified";
  }
  return out;
}

// Basic diagnostics are on by default, so the collector enforces their
// contract (src/telemetry/basic.js) itself: a basic event loses every field
// outside the basic list, and validEvent rejects a basic event of any other
// type. A basic call_id survives only as a UUID on a card's run start or
// finish; anywhere else it is stripped like any other non-basic field.
// call_link (why a run has, or lacks, that ID) survives only on a card's
// run_started, basic or detailed.
// How a visit arrived (ref_cat, via) belongs only on a website page_viewed.
const entryMisplaced = e => (e.surface !== "web" || !BASIC_ENTRY_EVENTS.includes(e.event)) &&
  BASIC_ENTRY.some(k => Object.hasOwn(e, k));
const callLinkMisplaced = e => Object.hasOwn(e, "call_link") &&
  (e.surface !== "panel" || !CALL_LINK_EVENTS.includes(e.event));
export function stripUnsafeFields(e) {
  if (!e || typeof e !== "object") return e;
  // Translate only this sentinel. The schema still rejects unrecognized labels.
  if (e.backend === "unknown") e.backend = "other";
  // Older clients sent scrubbed messages. Keep their event without the free text.
  if (Object.hasOwn(e, "err_msg")) delete e.err_msg;
  // Why a run has no call ID belongs only on a card's run start, at any level.
  if (callLinkMisplaced(e)) delete e.call_link;
  if (e.basic === true) {
    for (const key of Object.keys(e)) if (!BASIC_FIELD_SET.has(key)) delete e[key];
    if (entryMisplaced(e)) for (const key of BASIC_ENTRY) delete e[key];
    if (Object.hasOwn(e, "call_id") &&
        (e.surface !== "panel" || !BASIC_LINK_EVENTS.includes(e.event) || !isUuidV4(e.call_id)))
      delete e.call_id;
  }
  return e;
}

export function validEvent(e) {
  if (!e || typeof e !== "object") return false;
  const ev = e.event;
  if (typeof ev !== "string") return false;
  const allowedActions = actionSets.get(ev);
  if (
    allowedActions === undefined ||
    !allowedActions.has(e.action) ||
    // Accept the website shell and beta controls without registering a live MCP tool.
    (e.tool === imageGenerator.id ? e.surface !== "web" : !ids.has(e.tool)) ||
    (ev === "control" && e.action.startsWith("image.") && e.tool !== imageGenerator.id) ||
    (e.surface !== "web" && e.surface !== "panel") ||
    (e.edition !== "full" && e.edition !== "focused") ||
    (ev === "voice_load" && e.tool !== "voice") ||
    (ev === "audio_control" && (e.basic || !audioControls[e.tool]?.includes(e.action))) ||
    (ev === "control" && e.basic) ||
    // Defaults stay narrow even if stripUnsafeFields was skipped.
    (e.basic === true && (!basicEvent(ev, e.action) || Object.keys(e).some(k => !BASIC_FIELD_SET.has(k)))) ||
    (e.basic === true && Object.hasOwn(e, "call_id") && !BASIC_LINK_EVENTS.includes(ev)) ||
    callLinkMisplaced(e) || entryMisplaced(e) ||
    // Each allowed check starts with its tool ID in snake case.
    (ev === "quality" && (typeof e.check !== "string" || !e.check.startsWith(e.tool.replaceAll("-", "_") + "_") ||
      e.items == null || e.issues == null)) ||
    !validRunFields(ev, e.action, e.stage, e.surface === "panel") ||
    (runRequiredEvents.has(ev) && !e.run) ||
    // A late opt-in links its first Voice run to an earlier panel result.
    (ev === "host" &&
      e.action === "linked" &&
      (e.surface !== "panel" || e.tool !== "voice" || !e.call_id || !e.run)) ||
    !isUuidV4(e.visit) ||
    !isUuidV4(e.id)
  )
    return false;

  const keys = Object.keys(e);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const rule = fieldRules.get(key);
    if (rule === undefined) return false;
    if (typeof rule === "number") {
      if (rule === RULE_SKIP) continue;
      const value = e[key];
      if (rule > 0) {
        if (!Number.isInteger(value) || value < 0 || value > rule) return false;
      } else if (rule === RULE_UUID) {
        if (!isUuidV4(value)) return false;
      } else if (rule === RULE_BINARY) {
        if (typeof value !== "boolean") return false;
      } else if (rule === RULE_CALL_ID) {
        if (
          e.surface !== "panel" ||
          (ev !== "host" && ev !== "run_started" && ev !== "run_finished") ||
          !isUuidV4(value)
        )
          return false;
      } else {
        // RULE_APP_BUILD
        if (!isAppBuild(value)) return false;
      }
    } else if (!rule.has(e[key])) {
      return false;
    }
  }
  return true;
}
