// Fixed codes for the local package's failures and fallbacks. Every value is an
// ERROR_CODES label from the web app's src/telemetry/vocab.js (the repo's tests
// check that), so a CLI row and a browser event use one vocabulary. Codes come
// from HTTP statuses, Node error codes and our own checks, never from messages.
import { mirrorReason } from "../shared/fallback.js";

// Every code this module can return.
export const CLI_ERROR_CODES = Object.freeze([
  "http_400", "http_401", "http_403", "http_404", "http_408", "http_410", "http_413", "http_429", "http_4xx",
  "http_500", "http_502", "http_503", "http_504", "http_5xx",
  "fetch_failed", "offline", "dns_failed", "tls_failed", "connection_reset", "timeout", "stalled",
  "hash_mismatch", "size_mismatch", "truncated", "decompress_failed", "decode_failed",
  "out_of_memory", "quota_exceeded", "permission_denied", "cancelled", "invalid_input", "not_supported", "unknown",
  "cache_unavailable",
  // The two video tools only: what their page and its worker say went wrong.
  "too_large", "empty_input", "encode_failed", "bad_format", "module_load_failed",
  "session_failed", "inference_failed", "worker_failed", "worker_crashed", "wasm_compile", "wasm_unsupported",
  "canvas_lost",
]);

const EXACT_HTTP = new Set([400, 401, 403, 404, 408, 410, 413, 429, 500, 502, 503, 504]);

export function httpCode(status) {
  if (!Number.isInteger(status) || status < 400 || status > 599) return undefined;
  return EXACT_HTTP.has(status) ? "http_" + status : status < 500 ? "http_4xx" : "http_5xx";
}

const NODE_CODES = [
  [/^(ENOTFOUND|EAI_AGAIN|EAI_FAIL)$/, "dns_failed"],
  [/^(ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|UND_ERR_CLOSED)$/, "connection_reset"],
  [/^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/, "timeout"],
  [/CERT|^ERR_TLS|^ERR_SSL|^DEPTH_ZERO|^SELF_SIGNED/, "tls_failed"],
  [/^(ENOSPC|EDQUOT)$/, "quota_exceeded"],
  [/^(EACCES|EPERM|EROFS)$/, "permission_denied"],
  // A path where the cache expects a folder holds a file (or the reverse): the cache is unusable.
  [/^(ENOTDIR|EISDIR|EEXIST)$/, "cache_unavailable"],
  [/^ERR_(MEMORY_ALLOCATION_FAILED|BUFFER_TOO_LARGE)$|^ERR_STRING_TOO_LONG$/, "out_of_memory"],
  [/^(Z_DATA_ERROR|Z_BUF_ERROR)$/, "decompress_failed"],
];

// A failed fetch or file operation in Node: the code of the error or its cause.
export function nodeErrorCode(err) {
  for (const e of [err, err?.cause]) {
    const code = typeof e?.code === "string" ? e.code : "";
    if (code === "ERR_ACCESS_DENIED" && e.permission === "FileSystemRead") return "permission_denied";
    for (const [re, label] of NODE_CODES) if (re.test(code)) return label;
  }
  if (err?.name === "AbortError" || err?.name === "TimeoutError") return "timeout";
  if (err?.name === "RangeError" && /allocat|memory|buffer/i.test(String(err?.message))) return "out_of_memory";
  return "fetch_failed";
}

// Attach a fixed code (and status) to an error so callers and reports can read it.
export function coded(error, errCode, status) {
  if (error && typeof error === "object") {
    error.errCode = CLI_ERROR_CODES.includes(errCode) ? errCode : "unknown";
    if (Number.isInteger(status)) error.status = status;
  }
  return error;
}

// The fixed code for any error a command ends with.
export function errorCode(err) {
  // A throwing getter must never replace the failure the command returned.
  try { return classifyError(err); } catch { return "unknown"; }
}

function classifyError(err) {
  const fixed = err?.errCode;
  if (CLI_ERROR_CODES.includes(fixed)) return fixed;
  const http = httpCode(err?.status ?? err?.details?.status);
  if (http) return http;
  if (err?.name === "AbortError" || err?.code === "ABORT_ERR" || err?.code === "aborted") return "cancelled";
  if (err?.code === "invalid_input") return "invalid_input";
  if (err?.code === "unsupported") return "not_supported";
  if (err?.code === "network_error") return "fetch_failed";
  if (typeof err?.code === "string" && /^E[A-Z]+$|^ERR_|^UND_ERR/.test(err.code)) {
    const code = nodeErrorCode(err);
    return code === "fetch_failed" && !/^UND_ERR/.test(err.code) ? "unknown" : code;
  }
  return "unknown";
}

// Why a download path failed and the next one was tried (FALLBACK_REASONS).
export const fallbackReasonOf = err => mirrorReason(errorCode(err), err?.status);
