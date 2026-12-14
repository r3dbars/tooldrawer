// PostHog MCP Analytics event contract. Only compiled tool names, descriptions,
// bounded categories and server-generated identifiers cross the boundary.
import { clientFamily, rpcSummary, sendPostHog } from "./observability.js";
import { classifyIntent } from "../tools/intent-category.js";

const names = new Map([
  ["initialize", "$mcp_initialize"],
  ["tools/list", "$mcp_tools_list"],
  ["tools/call", "$mcp_tool_call"],
  ["resources/list", "$mcp_resources_list"],
  ["resources/templates/list", "$mcp_resources_list"],
  ["resources/read", "$mcp_resource_read"],
]);
const protocols = ["2025-03-26", "2025-06-18", "2025-11-25"];
const bytes = new TextEncoder();

// Normalize known clients before export. A raw name may include a machine,
// organization or account. Header hints remain lower confidence.
function harness(name) {
  if (typeof name !== "string") return "other";
  if (/claude[- _]?code/i.test(name)) return "claude-code";
  if (/claude[- _]?desktop/i.test(name)) return "claude-desktop";
  if (/codex/i.test(name)) return "codex";
  if (/chatgpt/i.test(name)) return "chatgpt";
  if (/github[- _]?copilot/i.test(name)) return "github-copilot";
  if (/visual studio code|^vscode/i.test(name)) return "vscode";
  if (/^windsurf/i.test(name)) return "windsurf";
  return clientFamily(name);
}
const ttl = 30 * 60 * 1000;

// A signed correlation handle carries no authority over a tool or file. A
// missing, expired or altered handle only prevents cross-request grouping.
async function session(request, init, secret, edition) {
  const fallback = { id: crypto.randomUUID(), evidence: "request", client: "other" };
  if (init) {
    fallback.client = harness(init.params?.clientInfo?.name);
    fallback.protocol = protocols.includes(init.params?.protocolVersion)
      ? init.params.protocolVersion
      : protocols[1];
  }
  if (!secret || secret.length < 32) return fallback;
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  if (init) {
    const value = [fallback.id, Date.now(), fallback.client, fallback.protocol, edition].join(".");
    const signature = await crypto.subtle.sign("HMAC", key, bytes.encode(value));
    const mac = btoa(String.fromCharCode(...new Uint8Array(signature)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
    return { ...fallback, evidence: "issued", header: value + "." + mac };
  }
  const header = request.headers.get("mcp-session-id") || "";
  if (header.length > 160) return fallback;
  const [id, issued, client, protocol, scope, mac, ...extra] = header.split(".");
  if (scope !== edition || extra.length || !/^[\w-]{43}$/.test(mac || "") || Date.now() - Number(issued) > ttl)
    return fallback;
  const signature = Uint8Array.from(atob(mac.replaceAll("-", "+").replaceAll("_", "/") + "="), (c) =>
    c.charCodeAt(0),
  );
  if (!(await crypto.subtle.verify("HMAC", key, signature, bytes.encode(header.slice(0, -44))))) return fallback;
  return { id, client, protocol, evidence: "continued" };
}

function invalidReason(schema, args) {
  if (!schema) return "unknown_tool";
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args))) return "object_required";
  if (schema.required?.some((k) => !Object.hasOwn(args || {}, k))) return "missing";
  for (const [key, value] of Object.entries(args || {})) {
    if (!Object.hasOwn(schema.properties, key)) return "unsupported_key";
    if (value === null) return "null_value";
    if (typeof value !== "string") return "wrong_type";
  }
  return "invalid_value";
}

// Intent comes from the find_tool query category only, otherwise from the
// resolved live tool id. Raw queries never leave this function.
const label = /^[a-z][a-z0-9_-]{0,39}$/;
function intentOf(msg, info) {
  const query = msg.params?.arguments?.query;
  if (msg.params?.name === "find_tool" && typeof query === "string" && query.trim()) {
    let category;
    try {
      category = classifyIntent(query);
    } catch {
      /* Fall through to unknown. */
    }
    return [typeof category === "string" && label.test(category) ? category : "unknown", "query"];
  }
  if (info.tool !== "none" && info.tool !== "home") return [info.tool, "tool"];
  return ["unknown", "none"];
}

// Bounded reason a call found no usable tool: a search miss, a known tool
// that is not available here, an unknown tool, or an unknown input key.
function missingCapability(info, tool, reason) {
  if (!tool) return "unknown_tool";
  if (info.outcome === "no_matches") return "no_match";
  if (info.outcome === "soon") return "unavailable";
  if (info.outcome === "not_found") return "unknown_tool";
  if (info.outcome === "-32602") {
    if (reason === "unsupported_key") return "unknown_input_key";
    if (reason === "unavailable" || reason === "unknown_tool") return reason;
  }
  return undefined;
}

export async function mcpAnalytics(env, ctx, request, body, tools, server, hostHint) {
  if (
    env?.MCP_POSTHOG !== "on" ||
    !env.POSTHOG_PROJECT_TOKEN ||
    !["us", "eu"].includes(env.POSTHOG_REGION) ||
    !ctx?.waitUntil
  )
    return;
  try {
    const edition = new URL(request.url).pathname === "/mcp/claude" ? "focused" : "full";
    const init = !Array.isArray(body) && body?.method === "initialize" && body.id != null ? body : null;
    const s = await session(request, init, env.MCP_SESSION_KEY, edition);
    const reported = s.client !== "other";
    const shared = {
      $mcp_source: "posthog_mcp_analytics",
      $mcp_server_name: server.name,
      $mcp_server_version: server.version,
      $mcp_server_build: env.RELEASE_SHA || "local",
      $mcp_protocol_version: s.protocol,
      $mcp_client_name: reported ? s.client : hostHint || "unknown",
      client_evidence: reported ? "reported" : hostHint ? "hint" : "unknown",
      $session_id: s.id,
      $mcp_session_id: s.id,
      session_evidence: s.evidence,
      edition,
      batch: Array.isArray(body),
      surface: "mcp",
    };
    const events = [];
    return {
      record(msg, response, elapsed, id) {
        try {
          if (!names.has(msg?.method) || msg.id == null || events.length >= 50) return;
          const info = rpcSummary(msg, response);
          const props = {
            ...shared,
            $mcp_duration_ms: elapsed,
            outcome: info.outcome,
            http_status: response?.status || 500,
          };
          if (msg.method === "initialize") {
            const capabilities = msg.params?.capabilities;
            props.ui_advertised = !!capabilities?.extensions?.["io.modelcontextprotocol/ui"];
            props.elicitation = !!capabilities?.elicitation;
            const version = msg.params?.clientInfo?.version;
            if (typeof version === "string" && /^\d{1,4}\.\d{1,3}(?:\.|$)/.test(version))
              props.$mcp_client_version = version.split(".").slice(0, 2).join(".");
            if (s.header && info.outcome === "ok") response.headers.set("Mcp-Session-Id", s.header);
          }
          if (msg.method === "tools/list") {
            props.$mcp_listed_tool_names = tools.map((t) => t.name);
            props.tool_count = tools.length;
          }
          if (msg.method === "resources/read")
            props.$mcp_resource_name = info.outcome === "ok" ? "tool_panel" : "unknown";
          if (msg.method === "tools/call") {
            const tool = tools.find((t) => t.name === msg.params?.name);
            const args = msg.params?.arguments;
            const failed = ["error", "exception"].includes(info.outcome) || info.outcome.startsWith("-");
            const invalid = info.outcome === "-32602";
            const reason = invalid ? info.reason ?? invalidReason(tool?.inputSchema, args) : undefined;
            const [intent, intentSource] = intentOf(msg, info);
            Object.assign(props, {
              $mcp_tool_name: tool?.name || "unknown",
              $mcp_tool_description: tool?.description?.slice(0, 512),
              $mcp_is_error: failed,
              $mcp_error_type: failed ? (invalid ? "validation" : "internal") : undefined,
              $mcp_error_message: failed
                ? invalid
                  ? reason
                  : info.outcome
                : undefined,
              $mcp_input_keys: Object.keys(tool?.inputSchema.properties || {}).filter((k) =>
                Object.hasOwn(args || {}, k),
              ),
              $mcp_tool_category: info.mode,
              tool: info.tool,
              route: info.mode,
              input_kind: info.shape,
              top_match: info.first,
              match_count: info.count,
              call_id: id,
              intent,
              intent_source: intentSource,
              missing_capability: missingCapability(info, tool, reason),
            });
          }
          events.push({ id, visit: s.id, event: names.get(msg.method), data: props });
        } catch {
          /* Never affect the reply. */
        }
      },
      flush() {
        if (events.length)
          try {
            ctx.waitUntil(sendPostHog(env, events));
          } catch {
            /* Closing request. */
          }
      },
    };
  } catch {
    return;
  }
}
