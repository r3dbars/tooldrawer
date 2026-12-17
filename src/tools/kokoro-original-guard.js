// Temporary: keep Claude's iPhone and iPad panels on the original Kokoro files.
// The compact download there is unproven (one report ends with "Could not
// download the local model"). To remove, delete this module and its callers in
// engine-runtime.js and voice-frame.js.
const CLAUDE_HOST = /(^|\.)(claudemcpcontent\.com|claudeusercontent\.com|claude\.ai|anthropic\.com)$/i;
export const ORIGINAL_KOKORO_PARAM = "kokoro=original";

// Only an embedded page on iOS WebKit (including iPadOS desktop mode) whose
// own host, an ancestor or the app's user agent identifies Claude. The speech
// frame cannot always see an opaque parent, so the Claude panel passes the
// decision in the frame URL.
export function keepOriginalKokoro(scope = globalThis) {
  try {
    const nav = scope.navigator || {}, ua = nav.userAgent || "";
    const ios = /\b(iPhone|iPad|iPod)\b/.test(ua) || (/\bMacintosh\b/.test(ua) && nav.maxTouchPoints > 1);
    if (!ios || !/AppleWebKit\//.test(ua)) return false;
    let framed = true;
    try { framed = scope.self !== scope.top; } catch { /* Cross-origin top. */ }
    if (!framed) return false;
    const location = scope.location;
    if (new RegExp("[?&]" + ORIGINAL_KOKORO_PARAM + "(&|$)").test(location?.search || "")) return true;
    if (/\bClaude\//.test(ua) || CLAUDE_HOST.test(location?.hostname || "")) return true;
    for (const origin of location?.ancestorOrigins ?? []) {
      try {
        if (CLAUDE_HOST.test(new URL(origin).hostname)) return true;
      } catch { /* "null" for an opaque ancestor. */ }
    }
    return false;
  } catch {
    return false;
  }
}
