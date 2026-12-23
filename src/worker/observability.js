import { verifyTicket } from "./panel-ticket.js";
import { intentCategories } from "../tools/intent-category.js";
// Bounded Cloudflare dimensions and optional delivery to independent sinks.
import { TOOLS_CATALOG } from "./catalog.js";
import {
  ERROR_NAMES, ERROR_CODES, ERROR_STAGES, MODEL_STAGES, MODEL_IDS, PANEL_ACTIONS, PANEL_MODES,
  HOST_APPS, GPU_VENDORS, VOICE_IDS, BACKENDS, ASSET_KINDS, TRANSFER_KINDS, COMPACT_OUTCOMES, TTFV_STAGES, INPUT_KINDS, isScrubbedMessage, errorName, classifyError,
  FALLBACK_REASONS,
  CAPABILITY_ACTIONS, CPU_REASONS, GPU_LIMIT_BANDS, GPU_PROBES, STORAGE_BANDS, ERROR_SITES,
} from "../telemetry/vocab.js";
import { MODEL_REV_LABELS, MODEL_VARIANTS, RUNTIMES } from "../telemetry/vocab.js";
import { RUN_MARK_STAGES, NAV_TYPES, ELAPSED_BANDS, REF_CATS, VIA_LABELS, CALL_LINKS } from "../telemetry/vocab.js";
import { CONTROLS, CONTROL_SET } from "../telemetry/controls/index.js";
import { BASIC_ENTRY, BASIC_ENTRY_EVENTS, BASIC_FIELD_SET, BASIC_LINK_EVENTS, CALL_LINK_EVENTS, basicEvent } from "../telemetry/basic.js";
import { validQaRun } from "../telemetry/qa-run.js";

// The QA run an audit request named (X-ToolDrawer-QA-Run or ?td_qa_run=), set
// by the router only on audit traffic. Never present on real traffic.
export const auditRun = env => env?.PROBE === "audit" && validQaRun(env.PROBE_RUN) ? env.PROBE_RUN : undefined;

const live = TOOLS_CATALOG.filter((t) => t.status === "live");
const ids = new Set(["home", ...live.map((t) => t.id)]);
const toolIdByMcpName = new Map();
for (const t of live) {
  if (!toolIdByMcpName.has(t.mcpToolName)) toolIdByMcpName.set(t.mcpToolName, t.id);
}
// The `method` label on MCP requests at the edge: every method a client may send
// a server in the MCP spec (2025-11-25), whether or not this server answers it,
// so a rise in "Method not found" names what clients asked for. `parse_error`
// is a body that did not parse. Any other method string is `unsupported`; a
// message with no method (a reply or a malformed request) is `other`. Labels
// are lower case (`logging/setlevel`).
export const MCP_METHODS = Object.freeze([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
  "skills/list",
  "skills/get",
  "resources/list",
  "resources/read",
  "resources/templates/list",
  "resources/subscribe",
  "resources/unsubscribe",
  "prompts/list",
  "prompts/get",
  "completion/complete",
  "logging/setLevel",
  "tasks/get",
  "tasks/result",
  "tasks/list",
  "tasks/cancel",
  "notifications/initialized",
  "notifications/cancelled",
  "notifications/progress",
  "notifications/roots/list_changed",
  "notifications/tasks/status",
  "parse_error",
]);
const methods = new Map(MCP_METHODS.map((m) => [m, m.toLowerCase()]));
export const methodLabel = (raw) => methods.get(raw) ?? (typeof raw === "string" ? "unsupported" : "other");
const clients = ["claude", "openai", "grok", "cursor", "codex", "t3", "other"];

// `$mcp_client_name` on native MCP events (src/worker/mcp-analytics.js). A
// reported name is matched against a fixed allowlist in the Worker and never
// sent raw: `unlisted` means the client sent a name that is not on the list.
// Without a reported name, `claude` or `openai` can come from a user agent hint,
// and `node`, `python` or `curl` from the HTTP client family. `unknown` is the rest.
export const MCP_CLIENT_NAMES = Object.freeze([
  "claude", "claude-code", "claude-desktop", "openai", "chatgpt", "codex", "cursor", "github-copilot", "vscode",
  "windsurf", "gemini", "zed", "cline", "goose", "lm-studio", "inspector", "sdk-default", "grok", "t3",
  "unlisted", "node", "python", "curl", "unknown",
]);
// `client_evidence`: where `$mcp_client_name` came from. `reported` is the
// client's own initialize name (listed or `unlisted`), `hint` a user agent that
// names a chat host, `inferred` only the HTTP client family. Never proof.
export const MCP_CLIENT_EVIDENCE = Object.freeze(["reported", "hint", "inferred", "unknown"]);
export function clientFamily(name) {
  if (typeof name !== "string") return "other";
  const n = name.toLowerCase();
  if (/^t3([ -]?code)?$/i.test(n)) return "t3";
  if (n.indexOf("claude") !== -1) return "claude";
  if (n.indexOf("openai") !== -1) return "openai";
  if (n.indexOf("grok") !== -1) return "grok";
  if (n.indexOf("cursor") !== -1) return "cursor";
  if (n.indexOf("codex") !== -1) return "codex";
  if (n.indexOf("other") !== -1) return "other";
  return n.indexOf("chatgpt") !== -1 ? "openai" : "other";
}

function hasNonWhitespace(s) {
  if (s.length === 0) return false;
  const c0 = s.charCodeAt(0);
  if (c0 > 32 && c0 < 127) return true;
  return s.trim().length > 0;
}

const editionCache = new Map();
export function editionFromUrl(url) {
  if (typeof url === "string") {
    const hit = editionCache.get(url);
    if (hit !== undefined) return hit;
    const scheme = url.startsWith("https://") ? 8 : url.startsWith("http://") ? 7 : 0;
    if (scheme) {
      const p = url.indexOf("/", scheme);
      if (p === -1) {
        if (url.indexOf("\\", scheme) === -1) {
          if (url.length <= 128 && url.indexOf("?") === -1 && url.indexOf("#") === -1) {
            if (editionCache.size >= 16) editionCache.clear();
            editionCache.set(url, "full");
          }
          return "full";
        }
      } else {
        let ok = true;
        for (let i = scheme; i < p; i++) {
          const c = url.charCodeAt(i);
          if (c <= 32 || c === 92 || c === 63 || c === 35) {
            ok = false;
            break;
          }
        }
        if (
          ok &&
          url.charCodeAt(p + 1) === 109 &&
          url.charCodeAt(p + 2) === 99 &&
          url.charCodeAt(p + 3) === 112
        ) {
          const next = p + 4;
          if (next === url.length) {
            if (url.length <= 128) {
              if (editionCache.size >= 16) editionCache.clear();
              editionCache.set(url, "full");
            }
            return "full";
          }
          const nc = url.charCodeAt(next);
          if (nc === 63 || nc === 35) return "full";
          if (
            nc === 47 &&
            url.charCodeAt(next + 1) === 99 &&
            url.charCodeAt(next + 2) === 108 &&
            url.charCodeAt(next + 3) === 97 &&
            url.charCodeAt(next + 4) === 117 &&
            url.charCodeAt(next + 5) === 100 &&
            url.charCodeAt(next + 6) === 101
          ) {
            const end = next + 7;
            if (end === url.length) {
              if (url.length <= 128) {
                if (editionCache.size >= 16) editionCache.clear();
                editionCache.set(url, "focused");
              }
              return "focused";
            }
            const ec = url.charCodeAt(end);
            if (ec === 63 || ec === 35) return "focused";
          }
        }
      }
    }
  }
  return new URL(url).pathname === "/mcp/claude" ? "focused" : "full";
}

const results = new WeakMap();
export function replyOutcome(response) {
  const tag = results.get(response);
  return tag ? tag.outcome : response?.status === 202 ? "notification" : "exception";
}
export function tagReply(response, result, code, reason) {
  const data = result?.structuredContent;
  const readyNow = data?.readyNow;
  let outcome;
  if (code) {
    outcome = String(code);
  } else if (result?.isError) {
    outcome = "error";
  } else if (data && (data.status === "soon" || data.status === "not_found")) {
    outcome = data.status;
  } else if (readyNow) {
    outcome = readyNow.length ? "matches" : "no_matches";
  } else if (result?._meta?.ui) {
    outcome = "panel_offered";
  } else {
    outcome = "ok";
  }
  results.set(response, {
    outcome,
    count: readyNow?.length || 0,
    first: readyNow?.[0]?.id,
    reason,
  });
  return response;
}

export function rpcSummary(msg, response) {
  const method = methodLabel(msg?.method);
  const tag = results.get(response);
  const outcome = tag ? tag.outcome : response?.status === 202 ? "notification" : "exception";
  const count = tag ? tag.count : 0;
  const rawFirst = tag ? tag.first : undefined;
  const rawReason = tag ? tag.reason : undefined;
  const reason =
    rawReason === "unsupported_key" || rawReason === "unavailable" || rawReason === "unknown_tool"
      ? rawReason
      : undefined;
  const first = rawFirst !== undefined && ids.has(rawFirst) ? rawFirst : "none";
  const rejected = outcome === "-32602";

  if (method !== "tools/call" || !msg.params) {
    return {
      method,
      reason,
      mode: rejected ? "rejected" : "none",
      tool: "none",
      outcome,
      count,
      first,
      shape: "none",
    };
  }

  const call = msg.params;
  const name = call.name;
  const args = call.arguments;
  let mode;
  let id;
  if (name === "find_tool") {
    mode = typeof args?.query === "string" && hasNonWhitespace(args.query) ? "search" : "browse";
  } else if (name === "open_tool") {
    mode = "open";
    if (typeof args?.tool_id === "string") id = args.tool_id.trim().toLowerCase();
  } else {
    mode = "direct";
    id = toolIdByMcpName.get(name);
  }

  let shape = "none";
  if (!rejected && mode !== "search" && mode !== "browse") {
    shape =
      typeof args?.youtube_url === "string"
        ? "video"
        : typeof args?.text === "string"
          ? "prefill"
          : "launch";
  }

  return {
    method,
    reason,
    mode: rejected ? "rejected" : mode,
    tool: id !== undefined && ids.has(id) ? id : "none",
    outcome,
    count,
    first,
    shape,
  };
}

export function observeRpc(env, request, msg, response, elapsed, hostHint, batch = false) {
  if (env?.MCP_METRICS !== "on" || env.PROBE === "smoke") return;
  const usage = env.MCP_USAGE;
  if (!usage) return;
  try {
    const method = methodLabel(msg?.method);
    const tag = results.get(response);
    const outcome = tag ? tag.outcome : response?.status === 202 ? "notification" : "exception";
    const count = tag ? tag.count : 0;
    const rawFirst = tag ? tag.first : undefined;
    const first = rawFirst !== undefined && ids.has(rawFirst) ? rawFirst : "none";
    const rejected = outcome === "-32602";

    let mode = "none";
    let tool = "none";
    let shape = "none";
    if (method === "tools/call" && msg.params) {
      const call = msg.params;
      const name = call.name;
      const args = call.arguments;
      let id;
      if (name === "find_tool") {
        mode = typeof args?.query === "string" && hasNonWhitespace(args.query) ? "search" : "browse";
      } else if (name === "open_tool") {
        mode = "open";
        if (typeof args?.tool_id === "string") id = args.tool_id.trim().toLowerCase();
      } else {
        mode = "direct";
        id = toolIdByMcpName.get(name);
      }
      if (id !== undefined && ids.has(id)) tool = id;
      if (!rejected && mode !== "search" && mode !== "browse") {
        shape =
          typeof args?.youtube_url === "string"
            ? "video"
            : typeof args?.text === "string"
              ? "prefill"
              : "launch";
      }
    }
    if (rejected) mode = "rejected";

    const reported = method === "initialize" ? clientFamily(msg.params?.clientInfo?.name) : "other";
    const host = reported === "other" ? hostHint || "other" : reported;
    const edition = editionFromUrl(request.url);
    const rel = env.RELEASE_SHA || "local";
    usage.writeDataPoint({
      indexes: [edition],
      blobs: [
        method,
        mode,
        tool,
        outcome,
        host,
        reported !== "other" ? "reported" : hostHint ? "hint" : "unknown",
        shape,
        first,
        env.PROBE === "audit" ? "audit-" + rel : rel,
        batch ? "batch" : "single",
        ...(auditRun(env) ? [auditRun(env)] : []),
      ],
      doubles: [elapsed, count, response?.status || 500],
    });
  } catch {
    /* Measurements must never break protocol delivery. */
  }
}

// Only allow documented discovery routes, never the raw request path or query.
const discoveryRoutes = new Map([
  ["/.well-known/agent-skills/index.json", "agent_skills_index"],
  ["/.well-known/agent-skills/tooldrawer/SKILL.md", "agent_skill"],
  ["/robots.txt", "robots"],
  ["/sitemap.xml", "sitemap"],
  ["/tools.json", "catalog"],
  ["/llms.txt", "index"],
  ["/llms-full.txt", "reference"],
  ["/.well-known/ai-catalog.json", "ai_catalog"],
  ["/mcp/server-card", "server_card"],
]);
export function observeDiscovery(env, path, method, host, tool) {
  if (env?.MCP_METRICS !== "on" || env.PROBE === "smoke") return;
  const usage = env.MCP_USAGE;
  if (!usage) return;
  const kind = tool ? "markdown" : discoveryRoutes.get(path);
  if (!kind) return;
  try {
    const rel = env.RELEASE_SHA || "local";
    usage.writeDataPoint({
      indexes: ["public"],
      blobs: [
        "discovery",
        kind,
        tool && ids.has(tool) ? tool : "none",
        "requested",
        host || "other",
        host ? "hint" : "unknown",
        "none",
        "none",
        env.PROBE === "audit" ? "audit-" + rel : rel,
        method,
        ...(auditRun(env) ? [auditRun(env)] : []),
      ],
      doubles: [0, 0, 0],
    });
  } catch {
    /* Never delay or block the document. */
  }
}

// Detailed, opt-in gestures. Nothing here accepts a label from the DOM.
export const audioControls = {
  voice: ["voices_opened", "voice_changed", "audition", "samples_opened", "sample_chosen",
    "sample_undone", "edit_opened", "text_edited", "options_opened", "model_auto", "model_small",
    "model_fast", "model_changed", "speed", "sentence_jump"],
  transcribe: ["pick_file", "pick_cancel", "file_unsupported", "record_stop", "record_discard",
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
  demo: ["shown", "failed", "loading-model", "working", "playing", "done", "error"],
  voice_load: ["loading", "compressed", "buffered", "progress", "ready", "load_failed", "cancelled"],
  interaction: ["file_picked", "file_dropped", "paste", "edited", "option_changed", "button", "link", "expanded", "collapsed"],
  lifecycle: ["hidden", "visible", "offline", "online", "exit", "restored", "storage_blocked"],
  action_taken: [
    "tour_complete", "moment_shown", "setup_seen", "handoff", "commands_open",
    "tour_skip",
    "tool_card",
    "setup",
    "copied",
    "copy_failed",
    "switch",
    "search_empty",
    "search_hit",
    "sample",
    "cache_clear", "cache_failed", "favorite", "unfavorite", "recent_clear",
    "tour_start", "tour_replay", "setup_host", "install_open", "library_filter",
    "tab_request", "tab_denied", "tab_missing_audio", "tab_started", "tab_failed",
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
  run_started: ["sample", "file", "mic", "tab", "script", "step", "paste", "prefill", "captions"],
  run_finished: ["ready", "empty", "cancelled", "failed", "timeout", "blocked", "step_complete"],
  // A run still active when the page was hidden or closed (action: last
  // stage), and one the next load found unfinished and unclosed (action: how
  // that page loaded). See src/ui/run-marker.js.
  run_hidden: RUN_MARK_STAGES,
  run_closed: RUN_MARK_STAGES,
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
  issue: [
    "script",
    "promise",
    "recording_interrupted",
    "decode",
    "runtime",
    "lookup",
    "permission",
    "worker",
    "network",
  ],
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
    "split_song_results",
    "depth_pop_results",
    "expression_frames", "sticker_output", "form_destinations", "handwriting_lines", "product_regions", "note_groups",
    "extract_pages", "redact_text_auto", "redact_auto", "redact_export_fixes", "sheet_rows", "receipt_rows", "sheet_fixes",
    "speech_word_times", "speaker_turn_times", "speaker_word_coverage", "clip_passage_times", "sound_label_frames",
    "subtitle_cue_translations", "audio_edit_first_preview", "ocr_pages_without_words", "face_photos_without_detection",
    "face_photos_export_unmasked", "face_photos_masks_adjusted", "contacts_merge_suggested", "receipts_unmatched_rows",
    "private_copy_names", "estimate_lines", "estimate_related", "audiobook_chapters", "queue_sections", "ticket_steps",
    "feedback_themes", "search_words", "search_related", "clean_audio_output", "clip_words", "caption_rows",
    "trace_blank_outline", "erase_unchanged_selection", "upscale_invalid_detail", "attention_flat_map", "grab_empty_mask",
    "board_default_corners", "charts_pages_without_figures", "takes_without_markers", "thread_excerpts", "compare_changes",
    "client_name_flags", "ocr_pages", "cutout_images",
  ],
  error: ["no_captions", "lookup_blocked", "busy", "video_unavailable", "other", "bad_json"],
  experiment: ["voice_startup"],
  variant: ["control", "treatment"],
  return_band: ["first", "same_day", "week", "month", "later", "unknown"],
  // How a website visit arrived, on page_viewed only (see entryMisplaced).
  ref_cat: REF_CATS,
  via: VIA_LABELS,
  layout: ["receipts", "table"],
  target: ["script", "grok", "claude", "chatgpt", "agents", "code", "mcp", "cursor", "vscode", "lmstudio", "claude-code", "codex", "gemini", "prompt", "snippet", "result", "favorites", "recent", "all"],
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
  client: clients,
  model: ["device", "auto", "fast", "small", "quick", "phonon", "recording", "cached", "moonshine", "other"],
  requested: ["auto", "fast", "small", "quick", "phonon", "recording"],
  execution: ["main", "worker", "bridge", "unknown"],
  player: ["device", "media", "stream", "web_audio"],
  backend: BACKENDS,
  stage: ["load", "read", "decode", "infer", "output", "work"],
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
  "wasm_simd", "wasm_threads", "sab", "persisted", "rec_audio", "rec_mp4", "rec_webm", "canvas_stream",
  "gpu_adapter", "gpu_fallback", "gpu_f16", "gpu_subgroups",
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
  ttfv_ms: 86400000, setup_ms: 86400000, gaps: 100000, gap_ms: 86400000, gap_max_ms: 86400000,
};
const sentryUserRe = /^[a-f0-9]{16,64}$/;
const sentryHostRe = /^o\d+\.ingest(?:\.[a-z]+)?\.sentry\.io$/;
const sentryPathRe = /^\/\d+$/;
const safeSchemaStrRe = /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/;

const HEX = new Uint8Array(128);
for (let c = 48; c <= 57; c++) HEX[c] = 1;
for (let c = 97; c <= 102; c++) HEX[c] = 1;

function isUuidV4(s) {
  if (typeof s !== "string" || s.length !== 36) return false;
  if (
    s.charCodeAt(8) !== 45 ||
    s.charCodeAt(13) !== 45 ||
    s.charCodeAt(18) !== 45 ||
    s.charCodeAt(23) !== 45 ||
    s.charCodeAt(14) !== 52
  )
    return false;
  const v = s.charCodeAt(19);
  if (v !== 56 && v !== 57 && v !== 97 && v !== 98) return false;
  return (
    (HEX[s.charCodeAt(0)] &
      HEX[s.charCodeAt(1)] &
      HEX[s.charCodeAt(2)] &
      HEX[s.charCodeAt(3)] &
      HEX[s.charCodeAt(4)] &
      HEX[s.charCodeAt(5)] &
      HEX[s.charCodeAt(6)] &
      HEX[s.charCodeAt(7)] &
      HEX[s.charCodeAt(9)] &
      HEX[s.charCodeAt(10)] &
      HEX[s.charCodeAt(11)] &
      HEX[s.charCodeAt(12)] &
      HEX[s.charCodeAt(15)] &
      HEX[s.charCodeAt(16)] &
      HEX[s.charCodeAt(17)] &
      HEX[s.charCodeAt(20)] &
      HEX[s.charCodeAt(21)] &
      HEX[s.charCodeAt(22)] &
      HEX[s.charCodeAt(24)] &
      HEX[s.charCodeAt(25)] &
      HEX[s.charCodeAt(26)] &
      HEX[s.charCodeAt(27)] &
      HEX[s.charCodeAt(28)] &
      HEX[s.charCodeAt(29)] &
      HEX[s.charCodeAt(30)] &
      HEX[s.charCodeAt(31)] &
      HEX[s.charCodeAt(32)] &
      HEX[s.charCodeAt(33)] &
      HEX[s.charCodeAt(34)] &
      HEX[s.charCodeAt(35)]) === 1
  );
}

function isAppBuild(s) {
  if (typeof s !== "string" || s.length !== 12) return false;
  return (
    (HEX[s.charCodeAt(0)] &
      HEX[s.charCodeAt(1)] &
      HEX[s.charCodeAt(2)] &
      HEX[s.charCodeAt(3)] &
      HEX[s.charCodeAt(4)] &
      HEX[s.charCodeAt(5)] &
      HEX[s.charCodeAt(6)] &
      HEX[s.charCodeAt(7)] &
      HEX[s.charCodeAt(8)] &
      HEX[s.charCodeAt(9)] &
      HEX[s.charCodeAt(10)] &
      HEX[s.charCodeAt(11)]) === 1
  );
}

const RESOLVED = Promise.resolve();
const POSTHOG_US_URL = "https://us.i.posthog.com/batch/";
const POSTHOG_EU_URL = "https://eu.i.posthog.com/batch/";
const NO_STORE_HEADERS = new Headers({ "Cache-Control": "no-store", Vary: "Origin" });
const utf8Decoder = new TextDecoder();

const actionSets = new Map();
const runRequiredEvents = new Set(["voice_load", "feedback", "quality", "artifact"]);
let schemaStringsSafe = true;
for (const id of ids) {
  if (typeof id !== "string" || !safeSchemaStrRe.test(id)) schemaStringsSafe = false;
}
for (const [ev, list] of Object.entries(actions)) {
  if (!safeSchemaStrRe.test(ev)) schemaStringsSafe = false;
  for (const a of list) {
    if (typeof a !== "string" || !safeSchemaStrRe.test(a)) schemaStringsSafe = false;
  }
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
const RULE_ERR_MSG = -5;

const fieldRules = new Map();
// Signed, collector-only fields need a serializer entry but must not be
// accepted as fields submitted by the browser.
const keyJsonPrefix = new Map([["mcp_family", '"mcp_family":'], ["qa_run", '"qa_run":']]);
for (const [key, list] of Object.entries(options)) {
  if (!safeSchemaStrRe.test(key)) schemaStringsSafe = false;
  for (const v of list) {
    if (typeof v !== "string" || !safeSchemaStrRe.test(v)) schemaStringsSafe = false;
  }
  fieldRules.set(key, new Set(list));
  keyJsonPrefix.set(key, '"' + key + '":');
}
for (const [key, max] of Object.entries(numeric)) {
  if (!safeSchemaStrRe.test(key)) schemaStringsSafe = false;
  fieldRules.set(key, max);
  keyJsonPrefix.set(key, '"' + key + '":');
}
for (const key of binary) {
  if (!safeSchemaStrRe.test(key)) schemaStringsSafe = false;
  fieldRules.set(key, RULE_BINARY);
  keyJsonPrefix.set(key, '"' + key + '":');
}
fieldRules.set("app_build", RULE_APP_BUILD);
fieldRules.set("view_id", RULE_UUID);
fieldRules.set("run", RULE_UUID);
fieldRules.set("workflow", RULE_UUID);
fieldRules.set("retry_of", RULE_UUID);
fieldRules.set("call_id", RULE_CALL_ID);
// A random ID for one model load, shared by its stages and the tool's runs.
fieldRules.set("load", RULE_UUID);
keyJsonPrefix.set("load", '"load":');
// A scrubbed developer error message. Only on detailed `error` events.
fieldRules.set("err_msg", RULE_ERR_MSG);
// Validated upfront before the own-key loop:
fieldRules.set("event", RULE_SKIP);
fieldRules.set("action", RULE_SKIP);
fieldRules.set("tool", RULE_SKIP);
fieldRules.set("surface", RULE_SKIP);
fieldRules.set("edition", RULE_SKIP);
fieldRules.set("visit", RULE_SKIP);
fieldRules.set("id", RULE_SKIP);

for (const key of ["app_build", "view_id", "run", "workflow", "retry_of", "call_id", "err_msg", "action", "tool", "surface", "edition"]) {
  keyJsonPrefix.set(key, '"' + key + '":');
}

const posthogSuffixKeys = new Set([
  "release",
  "audit_release",
  "schema",
  "distinct_id",
  "$process_person_profile",
  "$geoip_disable",
]);

export const eventSchema = {actions, options, binary, numeric};

// Every field the collector accepts, with the kind of value its rule allows:
// `enum` (a fixed list in eventSchema.options), `number` (a bounded integer),
// `flag` (a boolean), `id` (a random UUID or the 12-hex app build), `scrubbed`
// (err_msg, only as scrubMessage leaves it) or `envelope` (event, action, tool,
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
      : rule === RULE_ERR_MSG ? "scrubbed"
      : rule === RULE_SKIP ? "envelope"
      : "unclassified";
  }
  return out;
}

// err_msg is accepted only on a detailed `error` event and only when it is
// exactly what scrubMessage would produce. The collector drops a field that
// fails this instead of discarding the whole event.
function errMsgAllowed(e, value) {
  return e.event === "error" && e.basic !== true && isScrubbedMessage(value);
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
export function stripUnsafeFields(e) {
  if (!e || typeof e !== "object") return e;
  if (Object.hasOwn(e, "err_msg") && !errMsgAllowed(e, e.err_msg)) delete e.err_msg;
  // Why a run has no call ID belongs only on a card's run start, at any level.
  if (Object.hasOwn(e, "call_link") && (e.surface !== "panel" || !CALL_LINK_EVENTS.includes(e.event))) delete e.call_link;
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
    !ids.has(e.tool) ||
    (e.surface !== "web" && e.surface !== "panel") ||
    (e.edition !== "full" && e.edition !== "focused") ||
    (ev === "voice_load" && e.tool !== "voice") ||
    (ev === "audio_control" && (e.basic || !audioControls[e.tool]?.includes(e.action))) ||
    (ev === "control" && e.basic) ||
    // Defaults stay narrow even if stripUnsafeFields was skipped.
    (e.basic === true && (!basicEvent(ev, e.action) || Object.keys(e).some(k => !BASIC_FIELD_SET.has(k)))) ||
    (e.basic === true && Object.hasOwn(e, "call_id") && !BASIC_LINK_EVENTS.includes(ev)) ||
    entryMisplaced(e) ||
    (ev === "quality" && (!e.check || e.items == null || e.issues == null)) ||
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
      } else if (rule === RULE_ERR_MSG) {
        if (!errMsgAllowed(e, value)) return false;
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

const sentryDsnCache = new Map();
function parseSentryDsn(raw) {
  let cached = sentryDsnCache.get(raw);
  if (cached !== undefined) return cached;
  const dsn = new URL(raw);
  if (
    !sentryUserRe.test(dsn.username) ||
    !sentryHostRe.test(dsn.hostname) ||
    !sentryPathRe.test(dsn.pathname) ||
    dsn.protocol !== "https:" ||
    dsn.password ||
    dsn.port
  )
    return;
  cached = {
    endpoint: dsn.origin + "/api" + dsn.pathname + "/envelope/",
    hrefJson: JSON.stringify(dsn.href),
  };
  if (sentryDsnCache.size >= 8) sentryDsnCache.clear();
  sentryDsnCache.set(raw, cached);
  return cached;
}

function stripHyphens(id) {
  if (
    id.length === 36 &&
    id.indexOf("-") === 8 &&
    id.indexOf("-", 9) === 13 &&
    id.indexOf("-", 14) === 18 &&
    id.indexOf("-", 19) === 23 &&
    id.indexOf("-", 24) === -1
  ) {
    return id.slice(0, 8) + id.slice(9, 13) + id.slice(14, 18) + id.slice(19, 23) + id.slice(24);
  }
  return id.replaceAll("-", "");
}

function buildSentryBodyTrusted(dsn, e, environment, releaseJson) {
  const event_id = stripHyphens(e.id);
  const ts = Date.now() / 1000;
  const stage = e.stage || "none";
  const problem = e.problem || "none";
  let tags = "";
  if (e.app_build !== undefined) tags += '"app_build":"' + e.app_build + '"';
  if (e.tool !== undefined) tags += (tags ? "," : "") + '"tool":"' + e.tool + '"';
  if (e.surface !== undefined) tags += (tags ? "," : "") + '"surface":"' + e.surface + '"';
  if (e.stage !== undefined) tags += (tags ? "," : "") + '"stage":"' + e.stage + '"';
  if (e.browser !== undefined) tags += (tags ? "," : "") + '"browser":"' + e.browser + '"';
  if (e.model !== undefined) tags += (tags ? "," : "") + '"model":"' + e.model + '"';
  if (e.client !== undefined) tags += (tags ? "," : "") + '"client":"' + e.client + '"';
  if (e.qa_run !== undefined) tags += (tags ? "," : "") + '"qa_run":"' + e.qa_run + '"';
  return (
    '{"event_id":"' +
    event_id +
    '","dsn":' +
    dsn.hrefJson +
    '}\n{"type":"event"}\n{"event_id":"' +
    event_id +
    '","platform":"javascript","timestamp":' +
    ts +
    ',"level":"error","environment":"' +
    environment +
    '","release":' +
    releaseJson +
    ',"message":"' +
    e.surface +
    " / " +
    e.tool +
    " / " +
    e.event +
    " / " +
    e.action +
    " / " +
    stage +
    " / " +
    problem +
    '","fingerprint":["' +
    e.surface +
    '","' +
    e.tool +
    '","' +
    e.event +
    '","' +
    e.action +
    '","' +
    stage +
    '","' +
    problem +
    '"],"tags":{' +
    tags +
    "}}\n"
  );
}

function buildSentryBodyUntrusted(dsn, e, environment, release) {
  const event_id = stripHyphens(e.id);
  const fingerprint = [e.surface, e.tool, e.event, e.action, e.stage || "none", e.problem || "none"];
  const item = {
    event_id,
    platform: "javascript",
    timestamp: Date.now() / 1000,
    level: "error",
    environment,
    release,
    message: fingerprint.join(" / "),
    fingerprint,
    tags: {
      app_build: e.app_build,
      tool: e.tool,
      surface: e.surface,
      stage: e.stage,
      browser: e.browser,
      model: e.model,
      client: e.client,
      qa_run: e.qa_run,
    },
  };
  return (
    '{"event_id":' +
    JSON.stringify(event_id) +
    ',"dsn":' +
    dsn.hrefJson +
    '}\n{"type":"event"}\n' +
    JSON.stringify(item) +
    "\n"
  );
}

// os_major and major (browser major version) slice an issue by system and browser release; a
// chat app's webview on iPhone names no browser version (major 0), so there os_major does.
const sentryErrorTags = ["tool", "surface", "err_name", "err_code", "err_site", "backend", "model_id", "host_app", "platform", "browser",
  "device_class", "os_major", "major", "app_build", "status", "qa_run"];

// A `td_error` event grouped by tool, stage and reason. The scrubbed message
// goes in `extra`, never in a tag, the message or the fingerprint.
function buildSentryErrorBody(dsn, e, environment, release) {
  const event_id = stripHyphens(e.id);
  const stage = typeof e.action === "string" ? e.action : "none";
  const code = typeof e.err_code === "string" ? e.err_code : "unknown";
  const tags = { stage };
  for (const k of sentryErrorTags) {
    const v = e[k];
    if (typeof v === "string") tags[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) tags[k] = String(v);
  }
  const item = {
    event_id,
    platform: "javascript",
    timestamp: Date.now() / 1000,
    level: "error",
    environment,
    release,
    message: "td_error " + stage + " " + code,
    fingerprint: [typeof e.tool === "string" ? e.tool : "none", stage, code],
    tags,
  };
  if (typeof e.err_msg === "string" && e.basic !== true) item.extra = { err_msg: e.err_msg };
  return (
    '{"event_id":' +
    JSON.stringify(event_id) +
    ',"dsn":' +
    dsn.hrefJson +
    '}\n{"type":"event"}\n' +
    JSON.stringify(item) +
    "\n"
  );
}

// Which accepted events become Sentry issues. Model load failures are
// reported once, by the `error` event the client sends with them.
function sentryWorthy(e) {
  const ev = e.event;
  if (ev === "issue" || ev === "error") return true;
  // A run the next load found unfinished: the closest signal to a tab killed for memory.
  if (ev === "run_interrupted") return true;
  if (ev === "model_load" || ev === "control" || ev === "panel") return false;
  const act = e.action;
  return act === "failed" || act === "timeout" || act === "blocked";
}

// Delivery failures per destination and fixed class, summarised at most once a
// minute as `td_delivery_failures` (see flushDeliveryFailures). Log lines carry
// the destination and a status or class only, never a body, URL or message.
export const DELIVERY_FAILURE_KINDS = ["3xx", "4xx", "5xx", "timeout", "transport", "build"];
const deliveryFailures = new Map();
let deliveryWindowStart = 0;

function deliveryFailed(service, kind, status) {
  try {
    console.warn("Telemetry delivery failed", service, status === undefined ? kind : status);
    if (!deliveryFailures.size) deliveryWindowStart = Date.now();
    const key = (service === "sentry" ? "sentry_" : "posthog_") + kind;
    deliveryFailures.set(key, Math.min((deliveryFailures.get(key) || 0) + 1, 1000000));
  } catch {
    /* Counting never changes delivery. */
  }
}

function statusClass(status) {
  return status >= 500 ? "5xx" : status >= 400 ? "4xx" : "3xx";
}

async function sendTelemetry(service, url, body, send) {
  const start = Date.now();
  try {
    const r = await send(url, {
      method: "POST",
      body,
      headers: { "Content-Type": service === "posthog" ? "application/json" : "application/x-sentry-envelope" },
      // workerd supports manual and follow only. Refuse every redirect via r.ok.
      redirect: "manual",
      signal: AbortSignal.timeout(3500),
    });
    noteUpstream("background", service, upstreamOutcome(r.status), Date.now() - start);
    if (!r.ok) deliveryFailed(service, statusClass(r.status), r.status);
  } catch (err) {
    noteUpstream("background", service, upstreamOutcome(0, err), Date.now() - start);
    deliveryFailed(service, err?.name === "TimeoutError" ? "timeout" : "transport");
  }
}

export function deliverPostHogRaw(env, body, send = fetch) {
  if (env.PROBE === "smoke") return RESOLVED;
  const region = env.POSTHOG_REGION;
  if (!env.POSTHOG_PROJECT_TOKEN || (region !== "us" && region !== "eu")) return RESOLVED;
  return sendTelemetry("posthog", region === "us" ? POSTHOG_US_URL : POSTHOG_EU_URL, body, send);
}

export function sendPostHog(env, events, send = fetch) {
  if (env.PROBE === "smoke") return RESOLVED;
  const token = env.POSTHOG_PROJECT_TOKEN;
  const region = env.POSTHOG_REGION;
  if (!token || (region !== "us" && region !== "eu")) return RESOLVED;
  let body;
  try {
    const isAudit = env.PROBE === "audit";
    const auditRelease = env.RELEASE_SHA;
    const release = isAudit ? "local" : auditRelease || "local";
    const n = events.length;
    const batch = new Array(n);
    for (let i = 0; i < n; i++) {
      const item = events[i];
      batch[i] = {
        event: item.event,
        uuid: item.id,
        properties: isAudit
          ? {
              ...item.data,
              release,
              audit_release: auditRelease,
              schema: 1,
              distinct_id: item.visit,
              $process_person_profile: false,
              $geoip_disable: true,
            }
          : {
              ...item.data,
              release,
              schema: 1,
              distinct_id: item.visit,
              $process_person_profile: false,
              $geoip_disable: true,
            },
      };
    }
    body = JSON.stringify({ api_key: token, batch });
  } catch {
    deliveryFailed("posthog", "build");
    return RESOLVED;
  }
  return sendTelemetry("posthog", region === "us" ? POSTHOG_US_URL : POSTHOG_EU_URL, body, send);
}

function serializeCollectorBatchFallback(token, events, phRelease, isAudit, auditRelease) {
  const n = events.length;
  const batch = new Array(n);
  for (let i = 0; i < n; i++) {
    const e = events[i];
    const props = {};
    const keys = Object.keys(e);
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (k !== "event" && k !== "id" && k !== "visit") props[k] = e[k];
    }
    props.release = phRelease;
    if (isAudit) props.audit_release = auditRelease;
    props.schema = 1;
    props.distinct_id = e.visit;
    props.$process_person_profile = false;
    props.$geoip_disable = true;
    batch[i] = { event: "td_" + e.event, uuid: e.id, properties: props };
  }
  return JSON.stringify({ api_key: token, batch });
}

function serializeTrustedBatch(token, events, phRelease, isAudit, auditRelease) {
  const suffixHead =
    '"release":' +
    JSON.stringify(phRelease) +
    (isAudit && auditRelease !== undefined ? ',"audit_release":' + JSON.stringify(auditRelease) : "") +
    ',"schema":1,"distinct_id":';
  const suffixTail = ',"$process_person_profile":false,"$geoip_disable":true}}';
  let out = '{"api_key":' + JSON.stringify(token) + ',"batch":[';
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    out += (i ? ',{"event":"td_' : '{"event":"td_') + e.event + '","uuid":"' + e.id + '","properties":{';
    const keys = Object.keys(e);
    let sep = false;
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (k === "event" || k === "id" || k === "visit") continue;
      const v = e[k];
      if (v === undefined) continue;
      if (sep) out += ",";
      sep = true;
      out += keyJsonPrefix.get(k) + (typeof v === "string" ? (k === "err_msg" ? JSON.stringify(v) : '"' + v + '"') : v);
    }
    out += (sep ? "," : "") + suffixHead + '"' + e.visit + '"' + suffixTail;
  }
  return out + "]}";
}

function serializeUntrustedBatch(token, events, phRelease, isAudit, auditRelease) {
  const suffixHead =
    '"release":' +
    JSON.stringify(phRelease) +
    (isAudit && auditRelease !== undefined ? ',"audit_release":' + JSON.stringify(auditRelease) : "") +
    ',"schema":1,"distinct_id":';
  const suffixTail = ',"$process_person_profile":false,"$geoip_disable":true}}';
  let out = '{"api_key":' + JSON.stringify(token) + ',"batch":[';
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || typeof e !== "object") {
      return serializeCollectorBatchFallback(token, events, phRelease, isAudit, auditRelease);
    }
    const ev = "td_" + e.event;
    out += (i ? ',{"event":' : '{"event":') + JSON.stringify(ev);
    if (e.id !== undefined) out += ',"uuid":' + JSON.stringify(e.id);
    out += ',"properties":{';
    const keys = Object.keys(e);
    let sep = false;
    for (let j = 0; j < keys.length; j++) {
      const k = keys[j];
      if (k === "event" || k === "id" || k === "visit") continue;
      if (posthogSuffixKeys.has(k)) {
        return serializeCollectorBatchFallback(token, events, phRelease, isAudit, auditRelease);
      }
      const v = e[k];
      if (v === undefined) continue;
      const t = typeof v;
      if (t === "function" || t === "symbol" || t === "bigint") {
        return serializeCollectorBatchFallback(token, events, phRelease, isAudit, auditRelease);
      }
      if (sep) out += ",";
      sep = true;
      const kp = keyJsonPrefix.get(k);
      const keyPart = kp !== undefined ? kp : JSON.stringify(k) + ":";
      if (t === "string") {
        out += keyPart + JSON.stringify(v);
      } else if (t === "number") {
        out += keyPart + (Number.isFinite(v) ? v : "null");
      } else if (t === "boolean") {
        out += keyPart + (v ? "true" : "false");
      } else {
        out += keyPart + JSON.stringify(v);
      }
    }
    const visitJson = e.visit === undefined ? undefined : JSON.stringify(e.visit);
    if (visitJson === undefined) {
      out +=
        (sep ? "," : "") +
        '"release":' +
        JSON.stringify(phRelease) +
        (isAudit && auditRelease !== undefined ? ',"audit_release":' + JSON.stringify(auditRelease) : "") +
        ',"schema":1,"$process_person_profile":false,"$geoip_disable":true}}';
    } else {
      out += (sep ? "," : "") + suffixHead + visitJson + suffixTail;
    }
  }
  return out + "]}";
}

function forwardTrusted(env, events) {
  if (env.PROBE === "smoke") return RESOLVED;
  const token = env.POSTHOG_PROJECT_TOKEN;
  const region = env.POSTHOG_REGION;
  const canPostHog = Boolean(token && (region === "us" || region === "eu"));
  const canSentry = Boolean(env.SENTRY_DSN);
  if (!canPostHog && !canSentry) return RESOLVED;

  const isAudit = env.PROBE === "audit";
  const auditRelease = env.RELEASE_SHA;
  const release = auditRelease || "local";
  let phJob = null;
  if (canPostHog) {
    try {
      const body = serializeTrustedBatch(token, events, isAudit ? "local" : release, isAudit, auditRelease);
      phJob = sendTelemetry("posthog", region === "us" ? POSTHOG_US_URL : POSTHOG_EU_URL, body, fetch);
    } catch {
      deliveryFailed("posthog", "build");
    }
  }

  let jobs = null;
  if (canSentry) {
    let dsn;
    let dsnResolved = false;
    const sentryEnv = isAudit ? "audit" : auditRelease ? "production" : "development";
    let releaseJson;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (sentryWorthy(e)) {
        try {
          if (!dsnResolved) {
            dsn = parseSentryDsn(env.SENTRY_DSN);
            dsnResolved = true;
            if (dsn) releaseJson = JSON.stringify(release);
          }
          if (!dsn) throw Error();
          const body =
            e.event === "error"
              ? buildSentryErrorBody(dsn, e, sentryEnv, release)
              : buildSentryBodyTrusted(dsn, e, sentryEnv, releaseJson);
          if (!jobs) jobs = phJob ? [phJob] : [];
          jobs.push(sendTelemetry("sentry", dsn.endpoint, body, fetch));
        } catch {
          deliveryFailed("sentry", "build");
        }
      }
    }
  }

  if (jobs) return Promise.all(jobs).then(() => undefined);
  return phJob || RESOLVED;
}

export function forward(env, events, send = fetch) {
  if (env.PROBE === "smoke") return RESOLVED;
  const token = env.POSTHOG_PROJECT_TOKEN;
  const region = env.POSTHOG_REGION;
  const canPostHog = Boolean(token && (region === "us" || region === "eu"));
  const canSentry = Boolean(env.SENTRY_DSN);
  if (!canPostHog && !canSentry) return RESOLVED;

  const isAudit = env.PROBE === "audit";
  const auditRelease = env.RELEASE_SHA;
  const release = auditRelease || "local";
  let phJob = null;
  if (canPostHog) {
    try {
      const body = serializeUntrustedBatch(token, events, isAudit ? "local" : release, isAudit, auditRelease);
      phJob = sendTelemetry("posthog", region === "us" ? POSTHOG_US_URL : POSTHOG_EU_URL, body, send);
    } catch {
      deliveryFailed("posthog", "build");
    }
  }

  let jobs = null;
  if (canSentry) {
    let dsn;
    let dsnResolved = false;
    const sentryEnv = isAudit ? "audit" : auditRelease ? "production" : "development";
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      if (sentryWorthy(e)) {
        try {
          if (!dsnResolved) {
            dsn = parseSentryDsn(env.SENTRY_DSN);
            dsnResolved = true;
          }
          if (!dsn) throw Error();
          const body =
            e.event === "error"
              ? buildSentryErrorBody(dsn, e, sentryEnv, release)
              : buildSentryBodyUntrusted(dsn, e, sentryEnv, release);
          if (!jobs) jobs = phJob ? [phJob] : [];
          jobs.push(sendTelemetry("sentry", dsn.endpoint, body, send));
        } catch {
          deliveryFailed("sentry", "build");
        }
      }
    }
  }

  if (jobs) return Promise.all(jobs).then(() => undefined);
  return phJob || RESOLVED;
}

function sameOrigin(url, origin) {
  let start = 0;
  if (url.startsWith("https://")) start = 8;
  else if (url.startsWith("http://")) start = 7;
  else return origin === new URL(url).origin;
  let end = url.indexOf("/", start);
  if (end === -1) end = url.length;
  if (end <= start) return origin === new URL(url).origin;
  const last = url.charCodeAt(end - 1);
  if (last < 97 || last > 122) return origin === new URL(url).origin;
  let prevDot = false;
  for (let i = start; i < end; i++) {
    const c = url.charCodeAt(i);
    if (c === 46) {
      if (prevDot || i === start) return origin === new URL(url).origin;
      prevDot = true;
    } else if ((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45) {
      prevDot = false;
    } else {
      return origin === new URL(url).origin;
    }
  }
  return origin.length === end && url.startsWith(origin);
}

let cachedPanelOriginsRaw;
let cachedPanelOriginsSet;
function isAllowedPanelOrigin(raw, origin) {
  if (typeof raw !== "string" || !raw) return false;
  if (raw !== cachedPanelOriginsRaw) {
    cachedPanelOriginsRaw = raw;
    cachedPanelOriginsSet = new Set(raw.split(","));
  }
  return cachedPanelOriginsSet.has(origin);
}

const SIGNED_CARD_OPENAI_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)?web-sandbox\.oaiusercontent\.com$/;
const SIGNED_CARD_CLAUDE_RE = /^https:\/\/[a-f0-9]{32}\.claudemcpcontent\.com$/;
const SIGNED_CARD_GROK_RE = /^sand-mcp-app:\/\/[a-z0-9.-]*$/i;
const SIGNED_CARD_VSCODE_RE = /^vscode-webview:\/\/[a-z0-9.-]+$/i;

// The signed collector (/api/panel-events) requires a valid HMAC ticket, so it
// accepts opaque/absent sandbox origins and verified host sandbox categories
// without widening the unsigned /api/events allowlist or returning wildcard CORS.
function isAllowedCardOrigin(requestUrl, rawPanelOrigins, origin) {
  if (origin === null || origin === "null" || origin === "https://grok.com") return true;
  if (typeof origin !== "string" || !origin) return false;
  if (sameOrigin(requestUrl, origin)) return true;
  if (origin.startsWith("https://")) {
    return (
      isAllowedPanelOrigin(rawPanelOrigins, origin) ||
      SIGNED_CARD_OPENAI_RE.test(origin) ||
      SIGNED_CARD_CLAUDE_RE.test(origin)
    );
  }
  return SIGNED_CARD_GROK_RE.test(origin) || SIGNED_CARD_VSCODE_RE.test(origin);
}

// ---------------------------------------------------------------------------
// Server-side failures and collector rejections. Fixed labels only: never a
// URL, path, query string, header value, request body or error message.

// Where a Worker failure happened. MCP calls also report through mcp-analytics.
export const SERVER_ROUTES = [
  "home", "page", "tool_page", "directory", "asset", "sample", "health", "discovery",
  "events", "panel_events", "youtube", "mcp", "other",
];
const SERVER_ROUTE_SET = new Set(SERVER_ROUTES);
const toolPaths = new Set(live.map((t) => t.path).filter((p) => typeof p === "string"));
const sitePages = new Set(["/tools", "/docs", "/pro", "/support", "/privacy", "/terms", "/voice-engine.html"]);

// A bounded route category from a pathname. The pathname itself is never kept.
export function serverRoute(pathname) {
  if (typeof pathname !== "string") return "other";
  if (pathname === "/") return "home";
  if (pathname === "/api/events") return "events";
  if (pathname === "/api/panel-events") return "panel_events";
  if (pathname.startsWith("/api/youtube/")) return "youtube";
  if (pathname === "/mcp" || pathname === "/mcp/claude") return "mcp";
  if (pathname === "/health" || pathname === "/api/status") return "health";
  if (pathname.startsWith("/examples/")) return "sample";
  if (discoveryRoutes.has(pathname) || pathname.startsWith("/.well-known/") || pathname.endsWith(".md")) return "discovery";
  if (sitePages.has(pathname)) return "page";
  if (toolPaths.has(pathname)) return "tool_page";
  if (pathname === "/claude" || pathname.startsWith("/claude/")) return "directory";
  if (/\.[a-z0-9]{1,8}$/i.test(pathname)) return "asset";
  return "other";
}

const SERVER_EVENT_WINDOW_MS = 60000;
const SERVER_EVENT_MAX_PER_WINDOW = 20;

// One send per key per minute, at most 20 sends a minute, per isolate. Returns
// the repeats folded in since the key last sent, or -1 to stay quiet.
function makeThrottle() {
  return { keys: new Map(), windowStart: 0, sent: 0 };
}
function throttle(t, key, now) {
  if (now - t.windowStart >= SERVER_EVENT_WINDOW_MS) {
    t.windowStart = now;
    t.sent = 0;
  }
  let slot = t.keys.get(key);
  if (slot && now - slot.last < SERVER_EVENT_WINDOW_MS) {
    slot.repeats = Math.min(slot.repeats + 1, 1000000);
    return -1;
  }
  if (t.sent >= SERVER_EVENT_MAX_PER_WINDOW) {
    if (slot) slot.repeats = Math.min(slot.repeats + 1, 1000000);
    return -1;
  }
  if (!slot) {
    if (t.keys.size >= 64) t.keys.clear();
    slot = { last: 0, repeats: 0 };
    t.keys.set(key, slot);
  }
  const repeats = slot.repeats;
  slot.last = now;
  slot.repeats = 0;
  t.sent++;
  return repeats;
}
const serverPostHogThrottle = makeThrottle();
const serverSentryThrottle = makeThrottle();

function phRelease(env) {
  const isAudit = env.PROBE === "audit";
  const props = { release: isAudit ? "local" : env.RELEASE_SHA || "local" };
  if (isAudit && env.RELEASE_SHA !== undefined) props.audit_release = env.RELEASE_SHA;
  if (auditRun(env)) props.qa_run = auditRun(env);
  return props;
}

function serverPostHogBody(env, event, props) {
  return JSON.stringify({
    api_key: env.POSTHOG_PROJECT_TOKEN,
    batch: [{
      event,
      uuid: crypto.randomUUID(),
      properties: {
        ...props,
        ...phRelease(env),
        schema: 1,
        distinct_id: "tooldrawer-worker",
        $process_person_profile: false,
        $geoip_disable: true,
      },
    }],
  });
}

function serverPostHogOn(env) {
  return (env.APP_METRICS === "on" || env.MCP_POSTHOG === "on") &&
    Boolean(env.POSTHOG_PROJECT_TOKEN) && (env.POSTHOG_REGION === "us" || env.POSTHOG_REGION === "eu");
}

// Worker failures go to Sentry only when a release switch is on, so a local
// `wrangler dev` with secrets stays quiet. Smoke probes never send.
function serverSentryOn(env) {
  return (env.APP_METRICS === "on" || env.MCP_POSTHOG === "on" || env.MCP_METRICS === "on") &&
    typeof env.SENTRY_DSN === "string" && env.SENTRY_DSN !== "" && env.PROBE !== "smoke";
}

// A Sentry envelope for a Worker-side event. Every value is a fixed label or a
// number: no URL, path, query, header, body or error message.
function serverSentryBody(env, message, level, fingerprint, tags, extra) {
  const dsn = parseSentryDsn(env.SENTRY_DSN);
  if (!dsn) return;
  const isAudit = env.PROBE === "audit";
  const qa_run = auditRun(env);
  const event_id = stripHyphens(crypto.randomUUID());
  const item = {
    event_id,
    platform: "javascript",
    logger: "worker",
    timestamp: Date.now() / 1000,
    level,
    environment: isAudit ? "audit" : env.RELEASE_SHA ? "production" : "development",
    release: env.RELEASE_SHA || "local",
    message,
    fingerprint,
    tags: { runtime: "worker", ...tags, ...(qa_run && { qa_run }) },
    extra,
  };
  return '{"event_id":"' + event_id + '","dsn":' + dsn.hrefJson + '}\n{"type":"event"}\n' + JSON.stringify(item) + "\n";
}

function sendServerSentry(env, ctx, body) {
  if (body) keep(ctx, sendTelemetry("sentry", parseSentryDsn(env.SENTRY_DSN).endpoint, body, fetch));
}

function keep(ctx, job) {
  try {
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
  } catch {
    /* Delivery is best effort. */
  }
}

// Record one Worker failure: an exception (`kind` "thrown") or a 5xx a route
// returned (`kind` "returned", no error, err_name "none"). Cloudflare Analytics
// Engine gets every occurrence (sampled by Cloudflare). PostHog and Sentry each
// get at most one per route, name, code and status per minute per isolate,
// carrying how many repeats were folded in, and at most 20 a minute per
// isolate. MCP calls are already recorded per call in Analytics Engine and
// PostHog, so an MCP failure goes to Sentry only. Pass recorded = false for an
// MCP failure outside that per-call record (before or around the call), so it
// is counted here too.
// `upstreamMs`, when given, is how long the route waited on its upstream before failing
// (YouTube lookups): AE double1, td_server_error `upstream_ms` and Sentry extra.
export function observeServerError(env, ctx, route, err, status = 500, kind = "thrown", recorded = true, upstreamMs) {
  if (!env || env.PROBE === "smoke") return;
  try {
    const waited = upstreamMs === undefined ? undefined : clampMs(upstreamMs);
    const r = SERVER_ROUTE_SET.has(route) ? route : "other";
    const returned = kind === "returned";
    const s = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 500;
    const err_name = returned ? "none" : errorName(err);
    const err_code = returned ? classifyError({ status: s }) : classifyError(err);
    const usage = env.MCP_USAGE;
    const counted = r !== "mcp" || !recorded;
    if (counted && env.MCP_METRICS === "on" && usage) {
      const rel = env.RELEASE_SHA || "local";
      usage.writeDataPoint({
        indexes: ["server"],
        blobs: ["server_error", r, "none", err_code, err_name, "none", "none", "none",
          env.PROBE === "audit" ? "audit-" + rel : rel, "error", ...(auditRun(env) ? [auditRun(env)] : [])],
        doubles: [waited ?? 0, 0, s],
      });
    }
    const now = Date.now();
    const key = (env.PROBE === "audit" ? "a|" : "p|") + r + "|" + err_name + "|" + err_code + "|" + s;
    if (counted && serverPostHogOn(env)) {
      const repeats = throttle(serverPostHogThrottle, key, now);
      if (repeats >= 0) {
        keep(ctx, deliverPostHogRaw(env, serverPostHogBody(env, "td_server_error", {
          route: r, err_name, err_code, status: s, repeats, ...(waited !== undefined && { upstream_ms: waited }),
        })));
      }
    }
    if (serverSentryOn(env)) {
      const repeats = throttle(serverSentryThrottle, key, now);
      if (repeats >= 0) {
        sendServerSentry(env, ctx, serverSentryBody(env,
          "td_server_error " + r + " " + err_name + " " + s, "error",
          [r, err_name, String(s)],
          { route: r, err_name, err_code, status: String(s), kind: returned ? "returned" : "thrown" },
          { repeats, ...(waited !== undefined && { upstream_ms: waited }) }));
      }
    }
  } catch {
    /* Failure reporting must never change the response. */
  }
}

// A 5xx a route returned rather than threw.
export function observeServerResponse(env, ctx, route, status) {
  observeServerError(env, ctx, route, undefined, status, "returned");
}

// A snapshot of delivery failures not yet summarised, for tests and debugging.
export function deliveryFailureStats() {
  return Object.fromEntries(deliveryFailures);
}

// Send the delivery-failure summary at least a minute after its first count.
// PostHog gets it when configured. When PostHog itself failed, Sentry gets a
// copy too, so an outage of one destination shows up in the other. A failed
// summary is counted again and reported next minute. Per isolate: an evicted
// isolate loses its last counts.
function flushDeliveryFailures(env, ctx) {
  if (!deliveryFailures.size || env.PROBE) return;
  const now = Date.now();
  const elapsed = now - deliveryWindowStart;
  if (elapsed < SERVER_EVENT_WINDOW_MS) return;
  const props = Object.fromEntries(deliveryFailures);
  props.window_s = Math.min(Math.round(elapsed / 1000), 86400);
  deliveryFailures.clear();
  try {
    if (serverPostHogOn(env)) keep(ctx, deliverPostHogRaw(env, serverPostHogBody(env, "td_delivery_failures", props)));
  } catch {
    /* Never block a request. */
  }
  try {
    let posthogFailed = false;
    for (const k of Object.keys(props)) if (k.startsWith("posthog_")) posthogFailed = true;
    if (posthogFailed && serverSentryOn(env)) {
      sendServerSentry(env, ctx, serverSentryBody(env, "td_delivery_failures posthog", "warning",
        ["td_delivery_failures", "posthog"], { destination: "posthog" }, props));
    }
  } catch {
    /* Never block a request. */
  }
}

// True when a per-isolate summary is waiting, so the Worker can skip the flush
// call on the hot path.
export function pipelineCountsPending() {
  return deliveryFailures.size > 0 || rejectCounts.size > 0;
}

// True when summed upstream waits are waiting to be written (flushUpstreamWaits).
export function upstreamWaitsPending() {
  return upstreamWaits.size > 0;
}

// Flush the per-isolate pipeline summaries from any request, not only from
// collector traffic, so a quiet collector still reports. Never throws.
export function flushPipelineCounts(env, ctx) {
  if (!env) return;
  try {
    flushRejects(env, ctx);
  } catch {
    /* Never block a request. */
  }
  try {
    flushDeliveryFailures(env, ctx);
  } catch {
    /* Never block a request. */
  }
}

// Write the per-isolate upstream sums from any request. Never throws.
export function flushUpstreamTiming(env) {
  if (!env) return;
  try {
    flushUpstreamWaits(env);
  } catch {
    /* Never block a request. */
  }
}

// ---- Upstream waits ----
// Workers advance Date.now() only across I/O (docs/telemetry.md#worker-clock), so the clock read
// on each side of an awaited upstream call is the real time spent waiting on it. Two shapes, both
// in Analytics Engine with index1 "server" and blob1 "upstream":
// - "request" rows (blob10): one per request on a low-volume route that waits on an upstream
//   (YouTube lookups, sample clips, assets the Worker fetches). double1 is the wait in ms, double2
//   the upstream calls, double3 the reply status, double4 the longest single call.
// - "minute" rows: per-isolate sums for high-volume waits (PostHog and Sentry delivery after the
//   reply, the collector's rate limiter), written at most once a minute. double1 is the summed
//   wait, double2 the calls, double4 the longest. Mean = sum(double1) / sum(double2).
// Labels only: route category, upstream, outcome class, release. Never a URL, path or body.
export const UPSTREAMS = ["assets", "youtube", "caption_origin", "posthog", "sentry", "ratelimit"];
export const UPSTREAM_OUTCOMES = ["2xx", "3xx", "4xx", "5xx", "timeout", "transport"];
// Route categories for upstream rows: the server routes plus work after the reply.
export const UPSTREAM_ROUTES = [...SERVER_ROUTES, "background"];
const UPSTREAM_SET = new Set(UPSTREAMS);
const UPSTREAM_OUTCOME_SET = new Set(UPSTREAM_OUTCOMES);
const UPSTREAM_ROUTE_SET = new Set(UPSTREAM_ROUTES);
const UPSTREAM_MAX_MS = 600000;
const upstreamWaits = new Map();
let upstreamWindowStart = 0;

function clampMs(ms) {
  return Number.isFinite(ms) ? Math.min(Math.max(Math.round(ms), 0), UPSTREAM_MAX_MS) : 0;
}

// The outcome class of an upstream reply status, or of the error a call threw.
export function upstreamOutcome(status, err) {
  if (err !== undefined) return err?.name === "TimeoutError" ? "timeout" : "transport";
  return status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : status >= 200 ? "2xx" : "transport";
}

function upstreamBlobs(env, route, upstream, outcome, shape) {
  const rel = env.RELEASE_SHA || "local";
  return ["upstream", UPSTREAM_ROUTE_SET.has(route) ? route : "other", upstream, outcome, "none", "none", "none", "none",
    env.PROBE === "audit" ? "audit-" + rel : rel, shape, ...(auditRun(env) ? [auditRun(env)] : [])];
}

// One request's upstream wait: `ms` across `waits` calls, the longest `max`, the reply `status`.
export function observeUpstream(env, route, upstream, { ms, waits = 1, max = ms, status = 0, outcome } = {}) {
  if (env?.MCP_METRICS !== "on" || env.PROBE === "smoke" || !UPSTREAM_SET.has(upstream)) return;
  const usage = env.MCP_USAGE;
  if (!usage) return;
  try {
    const s = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
    const o = UPSTREAM_OUTCOME_SET.has(outcome) ? outcome : upstreamOutcome(s);
    usage.writeDataPoint({
      indexes: ["server"],
      blobs: upstreamBlobs(env, route, upstream, o, "request"),
      doubles: [clampMs(ms), Math.min(Math.max(Math.round(waits) || 0, 0), 1000), s, clampMs(max)],
    });
  } catch {
    /* Measurements never change the reply. */
  }
}

// Time one awaited call that returns a Response (or throws) and record it as a request row.
export async function timeUpstream(env, route, upstream, call) {
  const start = Date.now();
  let res;
  try {
    res = await call();
  } catch (err) {
    observeUpstream(env, route, upstream, { ms: Date.now() - start, outcome: upstreamOutcome(0, err) });
    throw err;
  }
  observeUpstream(env, route, upstream, { ms: Date.now() - start, status: res?.status });
  return res;
}

// A high-volume wait, summed per isolate and written at most once a minute.
export function noteUpstream(route, upstream, outcome, ms) {
  try {
    if (!UPSTREAM_SET.has(upstream) || !UPSTREAM_ROUTE_SET.has(route) || !UPSTREAM_OUTCOME_SET.has(outcome)) return;
    if (!upstreamWaits.size) upstreamWindowStart = Date.now();
    const key = route + "|" + upstream + "|" + outcome;
    const w = upstreamWaits.get(key) || { ms: 0, n: 0, max: 0 };
    const t = clampMs(ms);
    if (w.n < 1000000) { w.ms += t; w.n++; }
    if (t > w.max) w.max = t;
    upstreamWaits.set(key, w);
  } catch {
    /* Counting never changes delivery. */
  }
}

// A snapshot of the summed waits not yet written, for tests and debugging.
export function upstreamWaitStats() {
  return Object.fromEntries([...upstreamWaits].map(([k, w]) => [k, { ...w }]));
}

// Write the summed waits once at least a minute has passed since the first. Probe requests never
// flush. Without MCP_METRICS the sums are dropped. Per isolate: an evicted isolate loses its last minute.
function flushUpstreamWaits(env) {
  if (!upstreamWaits.size || env.PROBE) return;
  if (Date.now() - upstreamWindowStart < SERVER_EVENT_WINDOW_MS) return;
  const usage = env.MCP_METRICS === "on" ? env.MCP_USAGE : undefined;
  const rows = [...upstreamWaits];
  upstreamWaits.clear();
  if (!usage) return;
  for (const [key, w] of rows) {
    const [route, upstream, outcome] = key.split("|");
    try {
      usage.writeDataPoint({ indexes: ["server"], blobs: upstreamBlobs(env, route, upstream, outcome, "minute"), doubles: [w.ms, w.n, 0, w.max] });
    } catch {
      /* Measurements never change the reply. */
    }
  }
}

// Why the collector refused a request or an event. Counted per isolate and
// summarised at most once a minute as `td_collector_rejects`.
export const REJECT_REASONS = ["schema", "rate", "origin", "size", "ticket", "method", "type", "config"];
const REJECT_REASON_SET = new Set(REJECT_REASONS);
const rejectCounts = new Map();
let rejectWindowStart = 0;

function countReject(env, card, reason) {
  if (env.PROBE) return;
  const key = (card ? "panel_" : "web_") + (REJECT_REASON_SET.has(reason) ? reason : "schema");
  if (!rejectCounts.size) rejectWindowStart = Date.now();
  rejectCounts.set(key, Math.min((rejectCounts.get(key) || 0) + 1, 1000000));
}

function countDropped(env, key, n) {
  if (env.PROBE || !n) return;
  if (!rejectCounts.size) rejectWindowStart = Date.now();
  rejectCounts.set(key, Math.min((rejectCounts.get(key) || 0) + n, 1000000));
}

// A snapshot of the counts not yet summarised, for tests and debugging.
export function collectorRejectStats() {
  return Object.fromEntries(rejectCounts);
}

// Send the summary once at least a minute has passed since the first count in
// the window. An idle isolate keeps its counts until the next report arrives.
function flushRejects(env, ctx) {
  if (!rejectCounts.size || env.PROBE) return;
  const now = Date.now();
  const elapsed = now - rejectWindowStart;
  if (elapsed < SERVER_EVENT_WINDOW_MS) return;
  const props = Object.fromEntries(rejectCounts);
  props.window_s = Math.min(Math.round(elapsed / 1000), 86400);
  rejectCounts.clear();
  if (!serverPostHogOn(env)) return;
  try {
    keep(ctx, deliverPostHogRaw(env, serverPostHogBody(env, "td_collector_rejects", props)));
  } catch {
    /* Never block a report. */
  }
}

function reject(env, ctx, card, reason, status, headers) {
  try {
    countReject(env, card, reason);
    flushRejects(env, ctx);
  } catch {
    /* Counting never changes the reply. */
  }
  return new Response(null, { status, headers });
}

export async function collect(request, env, ctx, card = false) {
  if (env?.APP_METRICS !== "on") return new Response(null, { status: 404, headers: NO_STORE_HEADERS });
  const origin = request.headers.get("origin");
  if (card && request.method !== "POST") return reject(env, ctx, card, "method", 403, NO_STORE_HEADERS);
  if (card && !isAllowedCardOrigin(request.url, env.PANEL_ORIGINS, origin))
    return reject(env, ctx, card, "origin", 403, NO_STORE_HEADERS);
  if (!card && (!origin || origin === "null")) return reject(env, ctx, card, "origin", 403, NO_STORE_HEADERS);
  const panel = card || !sameOrigin(request.url, origin);
  if (!card && panel && (!origin.startsWith("https://") || !isAllowedPanelOrigin(env.PANEL_ORIGINS, origin))) {
    return reject(env, ctx, card, "origin", 403, NO_STORE_HEADERS);
  }
  const method = request.method;
  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Cache-Control": "no-store",
        Vary: "Origin",
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Max-Age": "600",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "content-type",
      },
    });
  }
  const headers = origin
    ? { "Cache-Control": "no-store", Vary: "Origin", "Access-Control-Allow-Origin": origin }
    : { "Cache-Control": "no-store", Vary: "Origin" };
  if (method !== "POST") return reject(env, ctx, card, "method", 405, headers);
  const type = request.headers.get("content-type");
  if (card ? !/^text\/plain(?:;\s*charset=utf-8)?$/i.test(type) : type !== "application/json")
    return reject(env, ctx, card, "type", 415, headers);
  if (!env.EVENT_LIMIT && env.RELEASE_SHA) return reject(env, ctx, card, "config", 503, headers);
  // Two limits. EVENT_IP_LIMIT caps everything from one address. EVENT_LIMIT then
  // gives each page or card (visit) its own budget at that address, so a busy tab
  // or many cards behind one address do not use up each other's reports. Without
  // the address cap, EVENT_LIMIT keys on the address alone, as before.
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const perVisit = !!(env.EVENT_LIMIT && env.EVENT_IP_LIMIT);
  if (env.EVENT_LIMIT) {
    const waitStart = Date.now();
    const { success } = await (perVisit ? env.EVENT_IP_LIMIT : env.EVENT_LIMIT).limit({ key: ip });
    noteUpstream(card ? "panel_events" : "events", "ratelimit", "2xx", Date.now() - waitStart);
    if (!success) return reject(env, ctx, card, "rate", 429, headers);
  }
  if (!request.body) return reject(env, ctx, card, "schema", 400, headers);
  const reader = request.body.getReader();
  try {
    const first = await reader.read();
    if (first.done) return reject(env, ctx, card, "schema", 400, headers);
    const firstVal = first.value;
    let bytes = firstVal.length;
    if (bytes > 8192) {
      void reader.cancel();
      return reject(env, ctx, card, "size", 413, headers);
    }
    let text;
    const second = await reader.read();
    if (second.done) {
      text = utf8Decoder.decode(firstVal);
    } else {
      const secondVal = second.value;
      if (bytes + secondVal.length > 8192) {
        void reader.cancel();
        return reject(env, ctx, card, "size", 413, headers);
      }
      const buf = new Uint8Array(8192);
      buf.set(firstVal, 0);
      buf.set(secondVal, bytes);
      bytes += secondVal.length;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const len = value.length;
        if (bytes + len > 8192) {
          void reader.cancel();
          return reject(env, ctx, card, "size", 413, headers);
        }
        buf.set(value, bytes);
        bytes += len;
      }
      text = utf8Decoder.decode(buf.subarray(0, bytes));
    }
    const payload = JSON.parse(text);
    const ticket = card && await verifyTicket(env.MCP_SESSION_KEY, payload?.ticket);
    if (card && !ticket) return reject(env, ctx, card, "ticket", 403, headers);
    const events = card ? payload.events : payload;
    if (!Array.isArray(events) || !events.length || events.length > 8) return reject(env, ctx, card, "schema", 400, headers);
    if (perVisit) {
      const visit = isUuidV4(events[0]?.visit) ? events[0].visit : "none";
      const waitStart = Date.now();
      const { success } = await env.EVENT_LIMIT.limit({ key: ip + "|" + visit });
      noteUpstream(card ? "panel_events" : "events", "ratelimit", "2xx", Date.now() - waitStart);
      if (!success) return reject(env, ctx, card, "rate", 429, headers);
    }
    // A page that learned it is an audit probe marks its events, because a report
    // sent while the page closes can lose the probe header. Like the header, the
    // mark only moves reports out of adoption counts. It is never forwarded.
    let audit = ticket?.audit === true;
    // A page may also mark the QA run it belongs to. Like the probe mark it is
    // removed before validation; the collector re-adds a checked run below.
    const runMarks = new Map();
    for (const e of events)
      if (e && typeof e === "object") {
        if (Object.hasOwn(e, "probe")) {
          if (e.probe === "audit") audit = true;
          delete e.probe;
        }
        if (Object.hasOwn(e, "qa_run")) {
          runMarks.set(e, e.qa_run);
          delete e.qa_run;
        }
      }
    if (audit && !env.PROBE) env = Object.assign(Object.create(env), { PROBE: "audit" });
    // A QA run id rides only on audit traffic. The signed ticket wins, then the
    // request header, then the page's mark. A run id on real traffic, or a
    // malformed one, is refused: the request with the header, or the marked event.
    const runHeader = request.headers.get("X-ToolDrawer-QA-Run");
    const probed = audit || !!env.PROBE;
    if (runHeader !== null && (!probed || !validQaRun(runHeader))) return reject(env, ctx, card, "schema", 400, headers);
    const batchRun = env.PROBE === "audit" ? ticket?.qa_run || runHeader || undefined : undefined;
    const accepted = [];
    let stripped = 0, basicStripped = 0;
    for (let i = 0; i < events.length; i++) {
      const e = events[i];
      // Basic card diagnostics need a signed ticket. Basic website events come
      // only from the same origin, like detailed ones.
      const mark = runMarks.get(e);
      if (e && typeof e === "object" && (e.surface === "panel") === panel && (!card || clients.includes(e.client)) &&
          (e.basic !== true || !panel || card) && (mark === undefined || (probed && validQaRun(mark)))) {
        const hadMsg = Object.hasOwn(e, "err_msg"), before = Object.keys(e).length;
        stripUnsafeFields(e);
        const lostMsg = hadMsg && !Object.hasOwn(e, "err_msg");
        if (lostMsg) stripped++;
        if (before - Object.keys(e).length > (lostMsg ? 1 : 0)) basicStripped++;
        if (validEvent(e)) {
          // Collector-only field. Never trust a family supplied by the panel.
          if (ticket?.family) e.mcp_family = ticket.family;
          // Collector-only too: the run is set here, from audit traffic only.
          const run = env.PROBE === "audit" ? batchRun || mark : undefined;
          if (run) e.qa_run = run;
          accepted.push(e);
        }
      }
    }
    try {
      countDropped(env, "dropped_events", events.length - accepted.length);
      countDropped(env, "msg_stripped", stripped);
      countDropped(env, "basic_stripped", basicStripped);
    } catch {
      /* Counting never changes the reply. */
    }
    if (!accepted.length) return reject(env, ctx, card, "schema", 400, headers);
    headers["Access-Control-Expose-Headers"] = "X-Accepted-Events";
    headers["X-Accepted-Events"] = String(accepted.length);
    // Tell an audit page so it can mark the reports it sends while closing.
    if (env.PROBE === "audit") {
      headers["Access-Control-Expose-Headers"] += ", X-ToolDrawer-Probe";
      headers["X-ToolDrawer-Probe"] = "audit";
      if (batchRun) {
        headers["Access-Control-Expose-Headers"] += ", X-ToolDrawer-QA-Run";
        headers["X-ToolDrawer-QA-Run"] = batchRun;
      }
    }
    ctx.waitUntil(schemaStringsSafe ? forwardTrusted(env, accepted) : forward(env, accepted));
    try {
      flushRejects(env, ctx);
    } catch {
      /* Never block a report. */
    }
    // HTTP 202 is not a null-body status; return a minimal JSON body instead of
    // an empty 0-byte body so Chromium (issue 371021302) does not emit spurious
    // Network.loadingFailed / net::ERR_ABORTED on empty Cache-Control: no-store
    // 202 responses. The client drains the body to EOF with arrayBuffer().
    headers["Content-Type"] = "application/json";
    return new Response("{}", { status: 202, headers });
  } catch {
    return reject(env, ctx, card, "schema", 400, headers);
  }
}
