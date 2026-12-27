// What more than one part of the server uses.
import { TOOLS_CATALOG } from "./catalog.js";
import { BASE_SECURITY_HEADERS } from "./security-headers.js";

export const CATALOG_LIST = Array.isArray(TOOLS_CATALOG) ? TOOLS_CATALOG : [];
export const LIVE_TOOLS = CATALOG_LIST.filter((tool) => tool && tool.status === "live");

// The MCP versions this server answers in. A client that asks for another one gets the default.
export const PROTOCOLS = ["2025-03-26", "2025-06-18", "2025-11-25"], DEFAULT_PROTOCOL = "2025-06-18";

export const UTF8_ENCODER = new TextEncoder();

export const MAX_ORIGINS = 16;
export function boundedSet(map, key, value, max = MAX_ORIGINS) {
  if (map.size >= max) {
    map.delete(map.keys().next().value);
  }
  map.set(key, value);
  return value;
}

const OPENAI_UA_RE = /openai|chatgpt/i;
const CLAUDE_UA_RE = /anthropic|claude/i;
export function resourceHost(request) {
  const ua = request.headers.get("user-agent");
  if (!ua) return null;
  const openai = OPENAI_UA_RE.test(ua);
  const claude = CLAUDE_UA_RE.test(ua);
  if (openai === claude) return null;
  return openai ? "openai" : "claude";
}

export const CORS_HEADER_OBJ = {
  ...BASE_SECURITY_HEADERS,
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, if-none-match, authorization, mcp-session-id, mcp-protocol-version, mcp-method, mcp-name",
  "access-control-expose-headers": "mcp-session-id",
};

const CORS_HEADERS = new Headers(CORS_HEADER_OBJ);
export const CORS_202_INIT = Object.freeze({ status: 202, headers: CORS_HEADERS });
export const CORS_204_INIT = Object.freeze({ status: 204, headers: CORS_HEADERS });
export const CORS_404_INIT = Object.freeze({ status: 404, headers: CORS_HEADERS });
export const JSON_CORS_INIT = Object.freeze({
  status: 200,
  headers: new Headers({ "content-type": "application/json", ...CORS_HEADER_OBJ }),
});
