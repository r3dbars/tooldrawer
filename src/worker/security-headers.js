// Headers for every site HTML page the Worker serves.
// Chat panels reach hosts as MCP resources, not through these routes, and are
// mounted from srcdoc or the resource itself. The only page a host frames
// cross-origin is /voice-engine.html, which keeps its own policy. Site pages are
// framed only by our own /compare-apps, so 'self' is enough.
// No script-src yet: pages use inline modules, wasm, blob workers and CDN
// imports, and srcdoc panels inherit the parent page's policy.
export const SITE_HTML_CSP = "frame-ancestors 'self'; object-src 'none'; base-uri 'self'";

export const BASE_SECURITY_HEADERS = Object.freeze({
  "x-content-type-options": "nosniff",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
});

export const SITE_HTML_SECURITY_HEADERS = Object.freeze({
  ...BASE_SECURITY_HEADERS,
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy": SITE_HTML_CSP,
});
