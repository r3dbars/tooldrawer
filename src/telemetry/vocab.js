// Shared, bounded telemetry vocabulary for the browser and the Worker.
// Every label here is a fixed developer constant. Nothing in this file may be
// derived from what a person typed, picked, recorded or linked.
// Control IDs live in ./controls/index.js. Import them from there so bundles
// that only classify errors do not carry the control registry.
import { KOKORO_VOICE_IDS } from "../tools/kokoro-voices.js";
import { PHONON_VOICE_IDS } from "../tools/phonon-voice-ids.js";
import { MODEL_REVS, SOURCE_REVS, RUNTIME_LABELS } from "./model-labels.js";

// Error constructor or DOMException names we expect. Anything else is "other".
export const ERROR_NAMES = [
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError",
  "AggregateError", "InternalError",
  // DOMException names
  "AbortError", "TimeoutError", "NetworkError", "NotAllowedError", "NotFoundError", "NotReadableError",
  "NotSupportedError", "InvalidStateError", "QuotaExceededError", "SecurityError", "DataError",
  "EncodingError", "OperationError", "UnknownError", "OverconstrainedError", "DataCloneError",
  "InvalidAccessError", "TransactionInactiveError", "ConstraintError", "VersionError", "ReadOnlyError",
  "InvalidCharacterError",
  // WebAssembly
  "CompileError", "LinkError", "RuntimeError",
  // WebGPU
  "GPUValidationError", "GPUOutOfMemoryError", "GPUInternalError", "GPUPipelineError",
  // ToolDrawer and SDK names
  "VoiceFrameTimeout", "VoiceLoadError", "SdkError", "ProtocolError",
  "FrameDenied", "VoiceHandshakeError", "VoiceSynthesisError",
  // Fallbacks when only the constructor is known (unnamed DOMException, worker
  // ErrorEvent, media element error).
  "DOMException", "ErrorEvent", "MediaError",
  "other",
];

// A fixed reason derived from name, HTTP status and message patterns.
export const ERROR_CODES = [
  // network
  "fetch_failed", "offline", "http_400", "http_401", "http_403", "http_404", "http_408", "http_410",
  "http_413", "http_429", "http_4xx", "http_500", "http_502", "http_503", "http_504", "http_5xx",
  "cors_blocked", "csp_blocked", "redirect_blocked", "connection_reset", "dns_failed", "tls_failed",
  "stalled", "timeout", "aborted",
  // integrity and parsing
  "hash_mismatch", "size_mismatch", "truncated", "bad_format", "decompress_failed", "parse_failed",
  // storage
  "quota_exceeded", "cache_unavailable", "opfs_unavailable", "idb_failed", "storage_blocked",
  // compute
  "wasm_compile", "wasm_memory", "wasm_unsupported", "simd_unsupported", "threads_unsupported",
  "webgpu_unavailable", "webgpu_no_adapter", "webgpu_device_lost", "webgpu_oom", "webgpu_validation",
  "shader_compile", "out_of_memory", "worker_failed", "worker_crashed", "session_failed", "inference_failed",
  // media
  "decode_failed", "unsupported_format", "audio_context_failed", "autoplay_blocked", "mic_denied",
  "mic_unavailable", "encode_failed",
  // host
  "host_timeout", "host_refused", "host_unsupported", "sandbox_blocked", "download_blocked",
  // generic
  "cancelled", "busy", "empty_input", "too_large", "permission_denied", "security_error",
  "not_supported", "invalid_state", "unknown",
  // Appended. Keep the order above stable.
  "blocked_by_client", "module_load_failed",
  "webgl_unavailable", "webgl_context_lost",
  // Local package: a command's arguments or input were not usable.
  "invalid_input",
  // A media element failed with no MediaError code; a same-origin script error
  // or a rejected promise with no thrown value; the browser's benign
  // ResizeObserver loop notice, kept apart so it can be filtered out.
  "media_failed", "script_no_value", "promise_no_value", "resize_loop",
  // The browser dropped a 2D canvas, as when its graphics process crashes.
  "canvas_lost",
  "quota_unknown",
];

// Where a failure happened. Used as the action of `td_error`.
export const ERROR_STAGES = [
  "model_fetch", "model_cache", "model_verify", "model_decode", "model_session", "model_infer",
  "input_read", "input_decode", "run", "output", "export", "playback", "record",
  "host", "panel", "worker", "storage", "network", "ui", "script", "promise",
];

// Where in our own code a caught error was reported (`err_site`), and the code
// it gets when nothing in the error itself says why (a bare TypeError from a
// storage API, an Error with an unmatched message). One fixed id per catch
// site, chosen by the developer; never derived from the error or the input.
export const ERROR_SITE_CODES = {
  // Media elements: a tool's own player.
  review_player: "media_failed",
  // Web storage, Cache Storage and IndexedDB.
  recent_tools: "storage_blocked",
  storage_estimate: "storage_blocked", clear_caches: "cache_unavailable", clear_ocr: "idb_failed", image_model: "storage_blocked",
  sample_cache: "cache_unavailable", voice_sample_cache: "cache_unavailable",
  // Code and data the page loads on demand, and lookups it makes.
  lazy_chunk: "module_load_failed",
  studio_runner: "module_load_failed", studio_warm: "module_load_failed",
  tool_icon: "fetch_failed",
  // The browser's video reader and writer, whose errors name no cause we know.
  video_read: "decode_failed", video_save: "encode_failed",
};
export const ERROR_SITES = Object.keys(ERROR_SITE_CODES);

// Model loading milestones. Used as the action of `td_model_load`.
export const MODEL_STAGES = [
  "start", "fetch_start", "fetch_done", "cache_hit", "cache_miss", "verify_done", "decode_done",
  "session_created", "first_infer", "ready", "failed", "fallback", "cancelled",
];

// Model families the live tools report.
export const MODEL_IDS = [
  "kokoro", "kitten", "phonon", "moonshine", "silero_vad", "denoise", "segment", "ocr", "upscale", "device_speech", "diarize",
  "cohere", "filler", "marblenet_vad", "firered_vad", "ced", "leanscene", "yunet", "dfine", "lr-asd", "tinyclip", "nemotron_diarize", "scnet", "other",
];

// Panel lifecycle. Used as the action of `td_panel`.
export const PANEL_ACTIONS = [
  "mount", "handshake_start", "handshake_ok", "handshake_failed", "handshake_timeout",
  "mode", "teardown", "resize", "theme", "ticket",
];

export const PANEL_MODES = ["restricted", "full", "standalone"];

// The app rendering the panel or page. Derived from host name, origin and user agent.
export const HOST_APPS = [
  "browser", "claude_desktop", "claude_web", "claude_ios", "claude_android",
  "chatgpt_desktop", "chatgpt_web", "chatgpt_ios", "chatgpt_android",
  "grok", "cursor", "vscode", "codex", "t3", "other",
];

// How a website visit arrived (`ref_cat` on the first page_viewed of a visit).
// Computed in the browser from the referrer's host name; the name itself never
// leaves the page. See src/telemetry/entry.js.
export const REF_CATS = ["direct", "internal", "search", "ai_chat", "github", "npm", "mcp_dir", "social", "other"];
// Labels our own listing links carry as `?via=<label>` (`via` on the same
// page_viewed). Anything not in this list is dropped in the browser and refused
// by the collector. Add a label here before a listing uses it.
export const VIA_LABELS = [
  "glama", "mcp_registry", "awesome_remote", "awesome_mcp", "docker", "cline", "mcpservers", "mcp_so",
  "pulsemcp", "lobehub", "mcp_market", "cursor_dir", "mcp_directory", "npm", "github", "producthunt", "hn",
  "reddit", "newsletter", "demo",
];

// Voice labels the speech tools ship. Device voices are always "device": a
// system voice name can be personal and never becomes a label.
export const VOICE_IDS = [
  ...KOKORO_VOICE_IDS,
  ...PHONON_VOICE_IDS,
  "quick_luna", "quick_jasper", "quick_rosie", "quick_bruno",
  "device", "other",
];

// Where a model runs. Anything else the page reports becomes "other".
// Kokoro's WebGL 2 accelerator is part of the `javascript` engine.
// `none`: the run finished without computing anything (a cached or recorded
// take), unlike `other`, a backend the page could not name.
export const BACKENDS = ["javascript", "webgpu", "wasm", "other", "none"];

// Which file of a model a load or failure is about, and how it arrived.
export const ASSET_KINDS = ["weights", "tokenizer", "lexicon", "voice", "runtime", "other"];
export const TRANSFER_KINDS = ["stream", "native", "gzip", "parts", "cache", "other"];
// Which Kokoro file served the model (`compact`): the compact file (`used`),
// browser storage (`cached`), or why the original downloaded. `guard` is for
// a page that keeps the original on purpose. None does today.
export const COMPACT_OUTCOMES = ["used", "cached", "guard", "off", "download", "hash", "decode", "size", "memory", "patch_stalled"];

// Time to first value: the first useful result after a person's input.
// `ttfv` event action and `ttfv_stage` field.
export const TTFV_STAGES = ["first_words", "first_audio", "first_preview", "first_result", "export_ready", "other"];
// How that input arrived (`input_kind`).
export const INPUT_KINDS = ["file", "drop", "text", "sample", "prefill", "mic", "paste", "other"];

export const GPU_VENDORS = ["apple", "nvidia", "amd", "intel", "qualcomm", "arm", "imagination", "google", "microsoft", "other", "none"];

// Why a load switched to a backup host, file or backend (`fallback_reason`).
// Dependency-free and shared with the local package; re-exported unchanged.
import { FALLBACK_REASONS, FALLBACK_SOURCES, mirrorReason, gpuReason } from "./fallback.js";
export { FALLBACK_REASONS, FALLBACK_SOURCES, mirrorReason, gpuReason };
// Exactly which model and runtime ran a load (`td_model_load`). `model_rev`
// names a file pinned in src/tools/model-files.json or pinned in source, and
// `runtime` an inference library version pinned in src, all generated into
// model-labels.js. `tooldrawer-js` is the in-repo JavaScript engine (Kokoro,
// Moonshine), whose version is the app build. `model_variant` is the weight
// file the session loaded: its dtype, `compact` for a decoded compact
// download and `bundled` when the weights are compiled into the runtime
// package, so the package version is the only choice.
const REVS = Object.freeze({ ...SOURCE_REVS, ...MODEL_REVS });
export const MODEL_REV_LABELS = [...new Set(Object.values(REVS)), "other"];
export const RUNTIMES = [...Object.values(RUNTIME_LABELS), "tooldrawer-js", "other"];
export const MODEL_VARIANTS = ["fp32", "fp16", "q8", "q4", "compact", "bundled", "other"];
// The three labels for one load: a manifest key or a source pin key (see
// SOURCE_REVS), a variant and a pinned `package@version` (or `tooldrawer-js`).
// Unknown keys leave a label out.
export function modelLabels(repo, model_variant, runtime) {
  const out = {};
  if (Object.hasOwn(REVS, repo)) out.model_rev = REVS[repo];
  if (MODEL_VARIANTS.includes(model_variant)) out.model_variant = model_variant;
  const lib = RUNTIME_LABELS[runtime] ?? (RUNTIMES.includes(runtime) ? runtime : undefined);
  if (lib) out.runtime = lib;
  return out;
}
// Runs that stop without run_finished. The last stage a run reached (action of
// run_hidden and run_closed, `stage` on run_interrupted), how the page that
// found an unfinished run was loaded (action of run_interrupted) and a band
// for how long ago that run started (`elapsed_band`). Such a run never says
// `read` or `decode`. A run that ends while opening the input can report
// those stages on run_finished.
export const ACTIVE_RUN_STAGES = ["work", "load", "infer", "output"];
export const RUN_MARK_STAGES = [...ACTIVE_RUN_STAGES, "read", "decode"];
export const NAV_TYPES = ["reload", "navigate", "back_forward", "other"];
export const ELAPSED_BANDS = ["under_10s", "under_1m", "under_5m", "under_30m", "over_30m"];
// Why a card's run does or does not carry the server's random call ID
// (`call_link` on a card's run_started; src/ui/metrics.js). `linked`: it does.
// `late_detailed`: a detailed Read Aloud run linked after opt-in. `no_result`:
// no tool result reached the card first (opened from the card itself, or the
// run began before the result). `no_meta`: the result carried no call ID.
// `edited`: the person changed the request (text, voice or a sample) since.
// `other_tool`: the call was for another tool, or the person switched tools.
// `stale`: a newer request superseded the result. `busy`: the result came
// while recording, so it was not applied. `consumed`: an earlier run in the
// card already used the call. `cancelled`: the host cancelled the call.
// `reset`: reporting restarted after the result (off and on, or detailed
// opt-in). `other`: anything else, such as a refused launch.
export const CALL_LINKS = [
  "linked", "late_detailed", "no_result", "no_meta", "edited", "other_tool", "stale", "busy", "consumed",
  "cancelled", "reset", "other",
];
// Device capabilities (`td_capability`, src/telemetry/capabilities.js).
export const CAPABILITY_ACTIONS = ["snapshot", "adapter", "backend"];
// Why the app ran a model on the CPU (`cpu_reason`), at the decision point.
export const CPU_REASONS = [
  "low_ram", "mobile", "ipad", "linux", "save_data", "slow_net", "no_webgpu", "no_adapter",
  "gpu_failed", "small_model", "cpu_only", "policy_other",
];
// Power-of-two bands for WebGPU adapter limits (`gpu_buf`, `gpu_bind`).
export const GPU_LIMIT_BANDS = ["lt128m", "128m", "256m", "512m", "1g", "2g", "4g"];
// Why a WebGPU adapter request gave no adapter (`gpu_probe`).
export const GPU_PROBES = ["null", "timeout", "error"];
// Order-of-magnitude storage quota bands (`storage_band`).
export const STORAGE_BANDS = ["lt1g", "1g", "10g", "100g"];

// Scrubbing lives in a dependency-free module; re-exported here unchanged.
import { MAX_MSG, scrubMessage, isScrubbedMessage } from "./scrub.js";
export { MAX_MSG, scrubMessage, isScrubbedMessage };

const NAME_SET = new Set(ERROR_NAMES);

// A thrown value may be a proxy or have changing getters. Only use the
// primitive we checked, and let one unreadable property fail independently.
function readErrorField(value, key) {
  try { return value?.[key]; } catch { return undefined; }
}

export function errorName(err) {
  const name = readErrorField(err, "name");
  if (NAME_SET.has(name)) return name;
  if (!err || typeof err !== "object") return "other";
  const ctor = readErrorField(err, "constructor");
  const fallback = readErrorField(ctor, "name");
  return NAME_SET.has(fallback) ? fallback : "other";
}

function errorMessage(err) {
  const message = readErrorField(err, "message");
  return typeof message === "string" ? message : "";
}

function readStatus(err, message) {
  const s = readErrorField(err, "status") ?? readErrorField(readErrorField(err, "response"), "status");
  if (Number.isInteger(s) && s >= 100 && s <= 599) return s;
  const m = /\b(?:http|status)[ :]*([1-5]\d\d)\b/i.exec(message);
  return m ? Number(m[1]) : undefined;
}

export function errorStatus(err) {
  return readStatus(err, errorMessage(err));
}

function httpCode(status) {
  if (!status || status < 400) return undefined;
  const exact = "http_" + status;
  if (ERROR_CODES.includes(exact)) return exact;
  return status < 500 ? "http_4xx" : "http_5xx";
}

// Order matters: the first match wins. Patterns cover the wording of Chrome,
// Safari, Firefox, onnxruntime-web and the WebGPU and WebAssembly runtimes.
const MESSAGE_RULES = [
  [/skipped uncached/i, "cancelled"],
  [/invalid voice output/i, "inference_failed"],
  [/webgl ?(context )?(was )?lost|webglcontextlost/i, "webgl_context_lost"],
  [/webgl.*(not |un)(available|supported)|(create|get) (a )?webgl/i, "webgl_unavailable"],
  [/quota|storage full|not enough (disk )?space|disk is full/i, "quota_exceeded"],
  [/err_blocked_by_client|blocked by (an )?(extension|client)/i, "blocked_by_client"],
  // A policy that blocks WebAssembly compilation: Chrome, Safari and Firefox wording. Without this
  // rule the CSP rule below calls it csp_blocked, which the engine files under model_fetch.
  [/refused to (compile or instantiate|create a) webassembly|wasm-unsafe-eval|webassembly\.\w+\(\)[^\n]*blocked by csp/i, "wasm_compile"],
  [/content security policy|\bcsp\b|refused to (connect|load)|err_blocked_by_csp/i, "csp_blocked"],
  [/\bcors\b|cross-origin|access-control|err_blocked_by_response/i, "cors_blocked"],
  [/failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|failed to load module script|loading chunk/i, "module_load_failed"],
  [/failed to fetch|^load failed|networkerror when attempting|network ?error/i, "fetch_failed"],
  [/no available backend|backend not (found|available)/i, "session_failed"],
  [/redirect/i, "redirect_blocked"],
  [/\bstall/i, "stalled"],
  [/timed? ?out|timeout/i, "timeout"],
  [/offline|internet connection appears to be offline|err_internet_disconnected|err_network_changed/i, "offline"],
  [/name not resolved|err_name_not_resolved|\bdns\b|hostname could not be found|server with the specified hostname/i, "dns_failed"],
  [/\bssl\b|\btls\b|certificate|err_cert|secure connection/i, "tls_failed"],
  [/connection (was )?(reset|lost|closed|refused|aborted)|network connection was lost|err_connection|err_http2|err_quic|err_empty_response|socket hang up|econnreset/i, "connection_reset"],
  [/hash|checksum|integrity|digest/i, "hash_mismatch"],
  [/size mismatch|unexpected (length|size)|content[-_ ]length/i, "size_mismatch"],
  [/\bjson\b|unexpected token|did not match the expected pattern|unexpected identifier/i, "parse_failed"],
  [/truncat|unexpected end|premature|incomplete/i, "truncated"],
  [/decompress|gzip|inflate|zstd|brotli/i, "decompress_failed"],
  [/device (was )?(lost|destroyed)|gpu device (was )?lost|devicelost/i, "webgpu_device_lost"],
  [/no (suitable |appropriate )?(gpu )?adapter|requestadapter|(get|find|request) (a |the )?(gpu |webgpu )?adapter|adapter (is |was )?null/i, "webgpu_no_adapter"],
  [/webgpu.*(not |un)(available|supported)|navigator\.gpu|webgpu is not/i, "webgpu_unavailable"],
  [/shader|wgsl|pipeline/i, "shader_compile"],
  [/wasm memory|webassembly\.memory|memory\.grow|could not allocate memory|cannot enlarge memory|failed to grow/i, "wasm_memory"],
  [/out of memory|\boom\b|allocation failed|cannot allocate|memory access out of bounds|array buffer allocation/i, "out_of_memory"],
  [/\bsimd\b/i, "simd_unsupported"],
  [/sharedarraybuffer|\bthreads\b|crossoriginisolated/i, "threads_unsupported"],
  [/webassembly|\bwasm\b/i, "wasm_compile"],
  [/session/i, "session_failed"],
  [/\bworker\b/i, "worker_failed"],
  [/autoplay|play\(\) (request|failed)|user didn't interact|user gesture/i, "autoplay_blocked"],
  [/audiocontext|audio context/i, "audio_context_failed"],
  [/unable to decode|decodeaudiodata|could not decode|no readable audio|decode/i, "decode_failed"],
  [/unsupported (format|type|codec)|not a valid|bad magic|invalid (header|format)|protobuf/i, "unsupported_format"],
  [/parse/i, "parse_failed"],
  [/indexeddb|\bidb\b/i, "idb_failed"],
  [/getdirectory|\bopfs\b|origin private/i, "opfs_unavailable"],
  [/\bcaches?\b|cache storage/i, "cache_unavailable"],
  [/\bbusy\b/i, "busy"],
  [/too (large|long|big)|exceeds/i, "too_large"],
  [/\bempty\b|no (text|audio|input)/i, "empty_input"],
  [/sandbox/i, "sandbox_blocked"],
  [/failed to fetch|load failed|networkerror|network error|\bfetch\b|download|trying to load file|service unavailable|gateway|\bimport\b/i, "fetch_failed"],
];

const NAME_RULES = {
  AbortError: "aborted",
  TimeoutError: "timeout",
  VoiceFrameTimeout: "timeout",
  QuotaExceededError: "quota_exceeded",
  SecurityError: "security_error",
  NotAllowedError: "permission_denied",
  NotSupportedError: "not_supported",
  InvalidStateError: "invalid_state",
  EncodingError: "decode_failed",
  CompileError: "wasm_compile",
  LinkError: "wasm_compile",
  RuntimeError: "inference_failed",
  GPUOutOfMemoryError: "webgpu_oom",
  GPUValidationError: "webgpu_validation",
  GPUPipelineError: "shader_compile",
  NetworkError: "fetch_failed",
  VoiceLoadError: "fetch_failed",
  FrameDenied: "csp_blocked",
  VoiceSynthesisError: "inference_failed",
};

// HTMLMediaElement error codes: 1 aborted, 2 network, 3 decode, 4 source not
// supported. A media element's `error` is a MediaError with only this number
// and an often empty, browser-worded message.
const MEDIA_CODES = { 1: "aborted", 2: "fetch_failed", 3: "decode_failed", 4: "unsupported_format" };
export const mediaErrorCode = code => Number.isInteger(code) && Object.hasOwn(MEDIA_CODES, code) ? MEDIA_CODES[code] : "media_failed";

export function classifyError(err) {
  return errorFields(err).err_code;
}

function classify(name, code, status, message) {
  const http = httpCode(status);
  if (http) return http;
  if (typeof code === "string" && ERROR_CODES.includes(code)) return code;
  if (name === "MediaError" && typeof code === "number") return mediaErrorCode(code);
  if (name === "AbortError" && /cancel/i.test(message)) return "cancelled";
  if (globalThis.navigator && globalThis.navigator.onLine === false && /fetch|network|load/i.test(message)) return "offline";
  for (const [re, cause] of MESSAGE_RULES) if (re.test(message)) return cause;
  return Object.hasOwn(NAME_RULES, name) ? NAME_RULES[name] : "unknown";
}

// Bounded fields for any caught error. `detail` adds the scrubbed message for
// local Diagnostics only. Never include that message in a report.
export function errorFields(err, { detail = false } = {}) {
  const name = errorName(err);
  const message = errorMessage(err);
  const status = readStatus(err, message);
  const text = typeof err === "string" ? err : message;
  const fields = { err_name: name, err_code: classify(name, readErrorField(err, "code"), status, text) };
  if (status) fields.status = status;
  if (detail) {
    const msg = scrubMessage(text);
    if (msg) fields.err_msg = msg;
  }
  return fields;
}

// Edit sizes only, never the text itself.
export function editShape(before, after) {
  const a = typeof before === "string" ? before.length : 0;
  const b = typeof after === "string" ? after.length : 0;
  return { chars: Math.min(1000000, b), chars_added: Math.min(1000000, Math.max(0, b - a)), chars_removed: Math.min(1000000, Math.max(0, a - b)) };
}

// Classify before dropping the message, even for the local diagnostic log.
export function drawerDiagnostic(error) {
  const { err_name: name, err_code: code, status } = errorFields(error);
  return { name, code, status };
}
