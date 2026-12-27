// Headers for every site HTML page the Worker serves.
// Chat panels reach hosts as MCP resources, not through these routes, and are
// mounted from srcdoc or the resource itself. The only page a host frames
// cross-origin is /voice-engine.html, which keeps its own policy.
// No script-src yet: pages use inline modules, wasm, blob workers and CDN
// imports, and srcdoc panels inherit the parent page's policy.
export const SITE_HTML_CSP =
  "frame-ancestors 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src 'self'";

export const BASE_SECURITY_HEADERS = Object.freeze({
  "x-content-type-options": "nosniff",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
});

// microphone=(self) keeps Speech to Text on the website. Chat panels do not
// inherit these headers: hosts apply the MCP resource CSP instead.
export const SITE_PERMISSIONS_POLICY =
  "camera=(), display-capture=(), geolocation=(), microphone=(self), payment=(), usb=(), browsing-topics=()";

export const SITE_HTML_SECURITY_HEADERS = Object.freeze({
  ...BASE_SECURITY_HEADERS,
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "SAMEORIGIN",
  "permissions-policy": SITE_PERMISSIONS_POLICY,
  "cross-origin-opener-policy": "same-origin",
  "content-security-policy": SITE_HTML_CSP,
});
