// The postMessage target for a chat host, shared by both MCP Apps clients
// (directory-app.js and panel-app.js) so their origin pinning cannot drift.
// The host's origin is learned from the first message its window sends (the
// ui/initialize reply) and then pinned: later messages must come from it and
// replies are addressed to it. Sandboxed hosts have an opaque origin ("null",
// also what custom schemes such as sand-mcp-app:// serialize to); postMessage
// cannot address one, so those keep "*" while the source window check stays.
export function postTarget(origin) {
  if (typeof origin !== "string" || origin === "null") return "*";
  try { return new URL(origin).origin === origin ? origin : "*"; } catch { return "*"; }
}
