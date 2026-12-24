import { reportError } from "./metrics.js";

// Report a failed host request with its original error. A host can time out,
// refuse or not support a method; add that fixed reason while keeping the
// error's own name and message. Pass no error for a refusal (`isError`
// result), whose content is never read. Never throws.
export function reportHostError(err, data) {
  try {
    const message = typeof err === "string" ? err : typeof err?.message === "string" ? err.message : "";
    const code = err == null ? "host_refused"
      : err.code === -32001 || /timed? ?out/i.test(message) ? "host_timeout"
      : err.code === -32601 || /method not found|not supported|unsupported/i.test(message) ? "host_unsupported"
      : undefined;
    // Copy the fields: DOMException getters reject a derived object.
    const reported = !code ? err
      : err && typeof err === "object" ? { name: err.name, message, status: err.status, code }
      : { name: "Error", message: err == null ? "Host refused the request" : String(err), code };
    reportError("host", reported, data);
  } catch {}
}
