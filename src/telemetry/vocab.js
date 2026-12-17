// Shared, bounded telemetry vocabulary for the browser and the Worker.
// Every label here is a fixed developer constant. Nothing in this file may be
// derived from what a person typed, picked, recorded or linked.
import { CONTROLS } from "./controls/index.js";
import { KOKORO_VOICES } from "../tools/kokoro-voices.js";

export { CONTROLS };

// Error constructor or DOMException names we expect. Anything else is "other".
export const ERROR_NAMES = [
  "Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError",
  "AggregateError", "InternalError",
  // DOMException names
  "AbortError", "TimeoutError", "NetworkError", "NotAllowedError", "NotFoundError", "NotReadableError",
  "NotSupportedError", "InvalidStateError", "QuotaExceededError", "SecurityError", "DataError",
  "EncodingError", "OperationError", "UnknownError", "OverconstrainedError", "DataCloneError",
  "InvalidAccessError", "TransactionInactiveError", "ConstraintError", "VersionError", "ReadOnlyError",
  "InvalidCharacterError", "SyntaxErr",
  // WebAssembly
  "CompileError", "LinkError", "RuntimeError",
  // WebGPU
  "GPUValidationError", "GPUOutOfMemoryError", "GPUInternalError", "GPUPipelineError",
  // ToolDrawer and SDK names
  "VoiceFrameTimeout", "VoiceLoadError", "SdkError", "ProtocolError",
  // Fallbacks when only the constructor is known (unnamed DOMException, worker
  // ErrorEvent, media element error) and the Worker's caption lookup error.
  "DOMException", "ErrorEvent", "MediaError", "CaptionError",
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
];

// Where a failure happened. Used as the action of `td_error`.
export const ERROR_STAGES = [
  "model_fetch", "model_cache", "model_verify", "model_decode", "model_session", "model_infer",
  "input_read", "input_decode", "run", "output", "export", "playback", "record",
  "host", "panel", "mcp", "worker", "storage", "network", "ui", "script", "promise",
];

// Model loading milestones. Used as the action of `td_model_load`.
export const MODEL_STAGES = [
  "start", "fetch_start", "fetch_done", "cache_hit", "cache_miss", "verify_done", "decode_done",
  "session_created", "first_infer", "ready", "failed", "fallback", "cancelled",
];

// Model families and files we ship. Keep in step with src/tools/model-files.json.
export const MODEL_IDS = [
  "kokoro", "kokoro_compact", "kitten", "moonshine", "whisper", "parakeet", "silero_vad",
  "denoise", "vision", "segment", "detect", "ocr", "embed", "upscale", "device_speech", "other",
];

// Panel lifecycle. Used as the action of `td_panel`.
export const PANEL_ACTIONS = [
  "mount", "handshake_start", "handshake_ok", "handshake_failed", "handshake_timeout",
  "mode", "backend_chosen", "teardown", "resize", "theme", "ticket", "context_limit",
];

export const PANEL_MODES = ["restricted", "full", "standalone"];

// The app rendering the panel or page. Derived from host name, origin and user agent.
export const HOST_APPS = [
  "browser", "claude_desktop", "claude_web", "claude_ios", "claude_android",
  "chatgpt_desktop", "chatgpt_web", "chatgpt_ios", "chatgpt_android",
  "grok", "cursor", "vscode", "codex", "t3", "other",
];

// Voice labels the speech tools ship. Device voices are always "device": a
// system voice name can be personal and never becomes a label.
export const VOICE_IDS = [
  ...KOKORO_VOICES.map((v) => v.id),
  "quick_luna", "quick_jasper", "quick_rosie", "quick_bruno",
  "device", "other",
];

export const GPU_VENDORS = ["apple", "nvidia", "amd", "intel", "qualcomm", "arm", "imagination", "google", "microsoft", "other", "none"];

export const MAX_MSG = 160;

// Remove anything a person could have supplied: links, paths, emails, quoted
// text, long numbers and identifiers. Keep the shape of the developer message.
// The result is stable (scrubbing it again returns it unchanged), at most 160
// printable ASCII characters, and never contains a quote, backslash, "@",
// "://" or a run of 8 or more hex digits. The collector re-runs this function
// and drops any err_msg that changes.
function scrubOnce(m) {
  return m
    .replace(/\b(?:blob|data|file|chrome-extension|moz-extension|safari-web-extension|webkit-masked-url):[^\s'"`)>\]]*/gi, "<url>")
    .replace(/(?<![\w.@+-])[a-z][a-z0-9+.-]*:\/\/[^\s'"`)>\]]*/gi, "<url>")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|@[\w-]+(?:\.[\w-]+)+/g, "<email>")
    .replace(/[\w.+-]*:\/\/[^\s'"`)>\]]*/g, "<url>")
    .replace(/www\.[\w-]+(?:\.[\w-]+)+[^\s'"`)>\]]*/gi, "<url>")
    .replace(/[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|app|dev|ai|co|me|us|uk|de|fr|jp|cn|ru|info|biz|edu|gov|xyz|site|online|cloud|tech|page|link|ly|tv|gg|so|sh)\b(?:[:/][^\s'"`)>\]]*)?/gi, "<url>")
    .replace(/"[^"]*"|(?<!\w)'[^'\n]*'(?!\w)|`[^`]*`|“[^”]*”|‘[^’]*’|«[^»]*»/g, "<q>")
    // Never join two runs by deleting what separated them.
    .replace(/[^\x20-\x7e]+/g, " ")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@%+~-]+){2,}[\\/]?|\b[A-Za-z]:\\[^\s]*|~\/[^\s]*/g, "<path>")
    .replace(/[0-9a-f]{8,}|\b[A-Za-z0-9+/_-]{24,}={0,2}/gi, "<id>")
    .replace(/\d{4,}/g, "#")
    .replace(/[\\"@]|:\/\//g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function scrubMessage(message) {
  if (typeof message !== "string" || !message) return undefined;
  let m = message.slice(0, 2000);
  // A replacement can expose a new match (a quote next to a new <path>), so
  // repeat until nothing changes. Each pass only shortens or keeps the text.
  for (let i = 0; i < 8; i++) {
    let next = scrubOnce(m);
    if (next.length > MAX_MSG) next = next.slice(0, MAX_MSG - 1).trimEnd() + "~";
    if (next === m) break;
    m = next;
  }
  return m ? m : undefined;
}

// True when a string is exactly what scrubMessage produces for itself. The
// collector uses this to accept err_msg; anything else is dropped.
export function isScrubbedMessage(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_MSG &&
    /^[\x20-\x21\x23-\x3f\x41-\x5b\x5d-\x7e]+$/.test(value) &&
    value.indexOf("://") === -1 &&
    !/[0-9a-f]{8,}|\d{8,}/i.test(value) &&
    scrubMessage(value) === value
  );
}

const NAME_SET = new Set(ERROR_NAMES);

export function errorName(err) {
  const n = err?.name;
  if (typeof n === "string" && NAME_SET.has(n)) return n;
  if (err && typeof err === "object" && err.constructor?.name && NAME_SET.has(err.constructor.name)) return err.constructor.name;
  return "other";
}

export function errorStatus(err) {
  const s = err?.status ?? err?.response?.status;
  if (Number.isInteger(s) && s >= 100 && s <= 599) return s;
  const m = /\b(?:http|status)[ :]*([1-5]\d\d)\b/i.exec(String(err?.message || ""));
  return m ? Number(m[1]) : undefined;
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
  [/quota|storage full|not enough (disk )?space|disk is full/i, "quota_exceeded"],
  [/err_blocked_by_client|blocked by (an )?(extension|client)/i, "blocked_by_client"],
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
};

export function classifyError(err) {
  if (err == null) return "unknown";
  const status = errorStatus(err);
  const http = httpCode(status);
  if (http) return http;
  const message = String(err.message ?? (typeof err === "string" ? err : ""));
  const name = errorName(err);
  if (typeof err.code === "string" && ERROR_CODES.includes(err.code)) return err.code;
  if (name === "AbortError" && /cancel/i.test(message)) return "cancelled";
  if (globalThis.navigator && globalThis.navigator.onLine === false && /fetch|network|load/i.test(message)) return "offline";
  for (const [re, code] of MESSAGE_RULES) if (re.test(message)) return code;
  return NAME_RULES[name] || "unknown";
}

// Bounded fields for any caught error. `detail` adds the scrubbed message and
// must only be used for opted-in detailed reports.
export function errorFields(err, { detail = false } = {}) {
  const fields = { err_name: errorName(err), err_code: classifyError(err) };
  const status = errorStatus(err);
  if (status) fields.status = status;
  if (detail) {
    const msg = scrubMessage(typeof err === "string" ? err : err?.message);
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
