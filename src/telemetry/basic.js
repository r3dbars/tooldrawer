// The basic diagnostics contract. Basic diagnostics are on by default on the
// website and in chat cards that carry a reporting ticket, so this list stays
// short: fixed labels, coarse device bands, outcomes and timings. Never text,
// names, filenames, URLs, queries, button or control names, voice choices,
// error messages or the chat app's own request IDs. src/ui/metrics.js sends only these
// events and fields with basic: true, and src/worker/observability.js enforces
// the same contract on its own, whatever a client sends.

// Event names allowed with basic: true. `host` only with BASIC_HOST_ACTIONS.
export const BASIC_EVENTS = Object.freeze([
  "page_viewed", "tool_opened", "run_started", "run_finished", "voice_load", "model_load",
  "playback", "export", "error", "issue", "lifecycle", "panel", "host", "ttfv",
  // A run still active when the page hid or closed, or found unfinished on the
  // next load in the same tab: last stage and fixed labels only.
  "run_hidden", "run_closed", "run_interrupted",
  "capability",
]);
export const BASIC_HOST_ACTIONS = Object.freeze(["connected", "failed", "launch_failed"]);

// Fields every event carries: which event, where, and random IDs that group
// one visit (30 minutes at most on the website) or one card.
export const BASIC_ENVELOPE = Object.freeze([
  "event", "action", "tool", "client", "surface", "edition", "visit", "id", "view_id", "seq",
  "elapsed_ms", "missing_events", "basic", "debug",
]);

// Coarse device and build facts.
export const BASIC_DEVICE = Object.freeze([
  "app_build", "platform", "device_class", "browser", "major", "os_major", "host_app",
  "ram", "cores", "gpu", "worker", "isolated", "touch", "width",
]);

// Per-event facts: run outcomes and stage timings, model loading, playback
// state, saves, errors (name, code and status only), pressure, panel steps and
// time to first value.
export const BASIC_DATA = Object.freeze([
  "run", "stage", "problem", "backend", "gpu_vendor", "execution", "player",
  "ms", "load_ms", "load_pct", "first_ms", "compute_ms", "download_ms", "init_ms", "read_ms", "import_ms",
  "decode_ms", "encode_ms", "fetch_ms", "verify_ms", "session_ms", "first_infer_ms", "ttfb_ms", "mount_ms",
  "model_id", "cache", "transfer", "asset", "bytes_mb", "mb", "attempt", "fallback", "warm",
  "generation_pct", "audio_s", "stalls", "stall_ms", "rate_pct", "position_s", "direction", "jump_s",
  "blocked_ms", "long_tasks", "heap_pct", "hidden", "format", "reused",
  // Which voice file served the model: compact, a cached original, or why not.
  "compact",
  // A load switched to a backup download host or backend, and the fixed reason.
  "mirror_fallback", "fallback_reason",
  "err_name", "err_code", "status", "online",
  // Which catch site in our own code reported an error: a fixed id from
  // ERROR_SITES (src/telemetry/vocab.js), never derived from the error.
  "err_site",
  "mode", "handshake_ms", "on",
  // Time to first value (fixed stage and input labels, and the setup step
  // before narration) and speech continuity counts.
  "ttfv_ms", "ttfv_stage", "input_kind", "setup_ms", "gaps", "gap_ms", "gap_max_ms",
  // Which pinned model file, weight variant and library version a load used,
  // and a random ID for that one load: facts about the app, not the person.
  "model_rev", "model_variant", "runtime", "load",
  // How long before the next load an unfinished run started, as a band.
  "elapsed_band",
  // Device capability bands (td_capability): Wasm features, WebGPU adapter
  // facts, whether storage is persistent, recording formats and why a model ran on
  // the CPU. Coarse yes/no flags and bands only (docs/telemetry.md).
  "wasm_simd", "wasm_threads", "sab", "persisted",
  "rec_audio", "rec_mp4", "rec_webm", "canvas_stream",
  "gpu_adapter", "gpu_probe", "gpu_fallback", "gpu_f16", "gpu_subgroups", "cpu_reason",
]);

// The random call ID ToolDrawer's server minted for the tool result that opened
// this card (`_meta["tooldrawer/call"]`, the same value as `call_id` on
// `$mcp_tool_call`). A random UUID with no content, no account and no person
// in it. Only on a card's run_started and run_finished, only in UUID form, and
// held in memory for that card. metrics.js and the collector each check this
// themselves; see stripUnsafeFields in src/worker/observability.js.
// `call_link` says, as one fixed label from CALL_LINKS (src/telemetry/vocab.js),
// whether a card's run carries that ID or why not. Only on a card's run_started.
export const BASIC_LINK = Object.freeze(["call_id", "call_link"]);
export const BASIC_LINK_EVENTS = Object.freeze(["run_started", "run_finished"]);
export const CALL_LINK_EVENTS = Object.freeze(["run_started"]);

// How a website visit arrived, on the visit's first page_viewed only: a fixed
// referrer category computed in the browser (never the host name or address)
// and the label from one of our own listing links (`?via=`), only when it is in
// the allowlist. Both from src/telemetry/vocab.js. metrics.js and the collector
// each check this themselves.
export const BASIC_ENTRY = Object.freeze(["ref_cat", "via"]);
export const BASIC_ENTRY_EVENTS = Object.freeze(["page_viewed"]);

export const BASIC_FIELDS = Object.freeze([...BASIC_ENVELOPE, ...BASIC_DEVICE, ...BASIC_DATA, ...BASIC_LINK, ...BASIC_ENTRY]);
export const BASIC_FIELD_SET = new Set(BASIC_FIELDS);
export const BASIC_EVENT_SET = new Set(BASIC_EVENTS);

export const basicEvent = (event, action) =>
  BASIC_EVENT_SET.has(event) && (event !== "host" || BASIC_HOST_ACTIONS.includes(action));

// Browser privacy signals. Either one turns basic diagnostics off.
export function privacySignal(nav = globalThis.navigator) {
  try {
    return nav?.globalPrivacyControl === true || nav?.doNotTrack === "1" || globalThis.doNotTrack === "1";
  } catch {
    return true;
  }
}

// localStorage flag for the website off switch. A plain "off", never an ID.
export const BASIC_OFF_KEY = "td-basic-v1";
