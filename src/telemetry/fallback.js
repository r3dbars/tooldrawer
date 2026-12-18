// Why a model load switched to a backup: another download host, another file or
// another backend. Shared byte for byte with packages/tooldrawer (see
// scripts/sync-cli-shared.mjs), so it imports nothing.
//
// Every reason is a fixed label chosen from an error's fixed code (an
// ERROR_CODES value from vocab.js, or the CLI's own codes) and HTTP status.
// Never pass a message, URL or file name here, and never return one.

export const FALLBACK_REASONS = [
  // A download host failed and the next one was tried.
  "mirror_http_4xx", "mirror_http_5xx", "mirror_timeout", "mirror_network", "mirror_blocked",
  // The bytes arrived but did not check out.
  "hash_mismatch", "size_mismatch", "truncated", "decompress_failed", "decode_failed",
  // A smaller or faster path could not start or keep going.
  "out_of_memory", "session_failed",
  "gpu_init_failed", "gpu_oom", "gpu_lost", "gpu_runtime_error",
  "other",
];

// Where a fallback went from and to, in the CLI's `fallbacks` list.
export const FALLBACK_SOURCES = ["compact", "mirror_gzip", "mirror", "origin", "webgpu", "wasm", "cpu", "other"];

const INTEGRITY = new Set(["hash_mismatch", "size_mismatch", "truncated", "decompress_failed", "decode_failed"]);
const TIMEOUT = new Set(["timeout", "stalled", "aborted"]);
const BLOCKED = new Set(["cors_blocked", "csp_blocked", "blocked_by_client", "redirect_blocked", "security_error"]);
const NETWORK = new Set(["fetch_failed", "offline", "dns_failed", "tls_failed", "connection_reset"]);
const MEMORY = new Set(["out_of_memory", "wasm_memory", "webgpu_oom", "quota_exceeded"]);
const LOST = new Set(["webgpu_device_lost", "webgl_context_lost"]);
const GPU_INIT = new Set(["webgpu_unavailable", "webgpu_no_adapter", "webgpu_validation", "webgl_unavailable",
  "shader_compile", "session_failed", "not_supported", "module_load_failed"]);

const httpStatus = status => Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;

// A download host failed. `code` is the error's fixed code, `status` its HTTP status.
export function mirrorReason(code, status) {
  const s = httpStatus(status);
  if (s >= 500 || /^http_5/.test(code)) return "mirror_http_5xx";
  if (s >= 400 || /^http_4/.test(code)) return "mirror_http_4xx";
  if (INTEGRITY.has(code)) return code;
  if (TIMEOUT.has(code)) return "mirror_timeout";
  if (BLOCKED.has(code)) return "mirror_blocked";
  if (NETWORK.has(code)) return "mirror_network";
  if (MEMORY.has(code)) return "out_of_memory";
  return "other";
}

// The GPU path failed and the load moved to the CPU. `running` is true when the
// session had started and failed during inference.
export function gpuReason(code, running = false) {
  if (MEMORY.has(code)) return "gpu_oom";
  if (LOST.has(code)) return "gpu_lost";
  if (GPU_INIT.has(code)) return "gpu_init_failed";
  return running ? "gpu_runtime_error" : "gpu_init_failed";
}

// A preferred model session could not start and a lighter one took over.
export function sessionReason(code) {
  return MEMORY.has(code) ? "out_of_memory" : "session_failed";
}

// Only known reasons leave a fallback record. Anything else is "other".
export const fallbackReason = reason => FALLBACK_REASONS.includes(reason) ? reason : "other";
