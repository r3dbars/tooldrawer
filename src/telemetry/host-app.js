// Which app renders this page or panel, from the host's self-reported name,
// the user agent, the frame origin and protocol. Returns one of HOST_APPS.
// Every input is self-reported, so treat the label as a hint, not proof.

const mobile = ua => /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "";

// iOS WKWebView omits the "Safari/" token that Safari and the other iOS
// browsers keep. Android WebView adds "; wv)" or an old "Version/x Chrome/" pair.
// A Mac app built on WKWebView looks like Safari without "Safari/".
export function isWebview(ua = "") {
  if (/iPhone|iPad|iPod/.test(ua)) return /AppleWebKit/.test(ua) && !/Safari\//.test(ua);
  if (/Android/.test(ua)) return /; wv\)/.test(ua) || /Version\/\d+\.\d+ Chrome\//.test(ua);
  return /Macintosh/.test(ua) && /AppleWebKit/.test(ua) && !/Safari\/|Chrome\/|Firefox\//.test(ua);
}

export function hostApp({ clientName = "", ua = "", origin = "", protocol = "", embedded = false } = {}) {
  const name = typeof clientName === "string" ? clientName.toLowerCase() : "";
  ua = typeof ua === "string" ? ua : "";
  let host = "";
  try { host = origin ? new URL(origin).hostname : ""; } catch {}
  const os = mobile(ua);
  const webview = isWebview(ua);
  if (protocol === "sand-mcp-app:" || name.includes("grok")) return "grok";
  if (/(^|\.)oaiusercontent\.com$/.test(host) || /chatgpt|openai/.test(name) || /ChatGPT/i.test(ua)) {
    if (/ChatGPT/i.test(ua)) return os ? "chatgpt_" + os : "chatgpt_desktop";
    if (os && webview) return "chatgpt_" + os;
    if (!os && webview) return "chatgpt_desktop";
    return "chatgpt_web";
  }
  if (/(^|\.)claudemcpcontent\.com$/.test(host) || name.includes("claude") || /\bClaude\//.test(ua)) {
    if (os && (webview || /\bClaude\//.test(ua))) return "claude_" + os;
    if (!os && (/Electron\//.test(ua) || /\bClaude\//.test(ua))) return "claude_desktop";
    return "claude_web";
  }
  if (/^t3([ -]?code)?$/.test(name)) return "t3";
  if (name.includes("cursor")) return "cursor";
  if (name.includes("codex")) return "codex";
  if (/vscode|visual studio code/.test(name)) return "vscode";
  return embedded ? "other" : "browser";
}

// Major OS version from the user agent, 0 when unknown or frozen.
export function osMajor(ua = "") {
  let m;
  if ((m = /(?:iPhone|CPU)(?: iPhone)? OS (\d+)_/.exec(ua))) return Math.min(99, +m[1]);
  if ((m = /Android (\d+)/.exec(ua))) return Math.min(99, +m[1]);
  if ((m = /Windows NT (\d+)\.(\d+)/.exec(ua))) {
    const v = +m[1] >= 10 ? 10 : { "6.1": 7, "6.2": 8, "6.3": 8 }[m[1] + "." + m[2]] || 0;
    return Math.min(99, v);
  }
  // Browsers freeze macOS at 10.15, so anything at or past that is unknown.
  if ((m = /Mac OS X (\d+)[_.](\d+)/.exec(ua))) return +m[1] === 10 && +m[2] >= 15 ? 0 : Math.min(99, +m[1]);
  return 0;
}
