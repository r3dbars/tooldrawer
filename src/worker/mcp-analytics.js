// PostHog MCP Analytics event contract. Only compiled tool names, descriptions,
// bounded categories and server-generated identifiers cross the boundary.
import {
  auditRun, clientFamily, deliverPostHogRaw, editionFromUrl, postHogBody, postHogRecord, replyOutcome, rpcSummary,
} from "./observability.js";
import { classifyIntent } from "../tools/intent-category.js";
import { getToolById, TOOLS_CATALOG } from "./catalog.js";
import { classifyError, ERROR_CODES, ERROR_NAMES, errorName } from "../telemetry/vocab.js";

// Direct calls require exact MCP names. open_tool accepts the catalog's aliases.
const audioTools = new Set(["voice", "transcribe", "clean-audio"]);
const audioByMcpName = new Map(TOOLS_CATALOG
  .filter(t => t.status === "live" && audioTools.has(t.id))
  .map(t => [t.mcpToolName, t.id]));

// What the panel opens with. Rejected calls open nothing.
function audioStart(audio, args, rejected) {
  if (rejected) return "none";
  if (audio === "voice") {
    const text = args?.text;
    return typeof text === "string" && text.trim() ? "chat_text" : "sample";
  }
  if (audio === "transcribe" && typeof args?.youtube_url === "string") return "youtube_link";
  return "local_input";
}

// Size bands only. A length can describe a value, never reproduce it.
function sizeBand(n) {
  if (n === 0) return "0";
  if (n <= 100) return "1-100";
  if (n <= 1000) return "101-1000";
  if (n <= 10000) return "1001-10000";
  return ">10000";
}

function valueType(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  return t === "string" || t === "number" || t === "boolean" || t === "object" ? t : "other";
}

// Bounded band for strings (length), arrays (length) and objects (own key count).
function valueBand(v) {
  if (typeof v === "string") return sizeBand(v.length);
  if (Array.isArray(v)) return sizeBand(v.length);
  if (v && typeof v === "object") {
    let n = 0;
    for (const k in v) {
      if (Object.hasOwn(v, k) && ++n > 10000) break;
    }
    return sizeBand(n);
  }
  return undefined;
}

// What a tools/call result carried. index.js notes a fixed developer shape on
// each reply it builds. Nothing from the reply body is read here.
const resultShapes = new WeakMap();
export const TOOL_RESULT_PANEL = Object.freeze({ text: 1, resource: 0, image: 0, structured: true, ui: true });
export const TOOL_RESULT_DATA = Object.freeze({ text: 1, resource: 0, image: 0, structured: true, ui: false });
export function noteToolResult(response, shape) {
  try {
    if (response && typeof response === "object" && shape) resultShapes.set(response, shape);
  } catch {
    /* Never affect the reply. */
  }
  return response;
}

function resultProps(response) {
  const r = resultShapes.get(response);
  return r && {
    result_block_count: r.text + r.resource + r.image,
    result_text_blocks: r.text,
    result_resource_blocks: r.resource,
    result_image_blocks: r.image,
    result_structured: r.structured,
    result_ui_meta: r.ui,
  };
}

// A fixed category for every protocol outcome.
function outcomeCategory(outcome) {
  switch (outcome) {
    case "panel_offered": return "panel";
    case "matches":
    case "no_matches": return "search";
    case "ok": return "ok";
    case "not_found": return "unavailable";
    case "error": return "tool_error";
    case "-32602": return "invalid_params";
    case "exception": return "exception";
    case "notification": return "notification";
    default: return outcome.charCodeAt(0) === 45 ? "rpc_error" : "other";
  }
}

const NAME_SET = new Set(ERROR_NAMES);
const CODE_SET = new Set(ERROR_CODES);
const RPC_ERROR_CODES = new Map([
  [-32700, "parse_failed"],
  [-32600, "bad_format"],
  [-32601, "not_supported"],
  [-32602, "bad_format"],
  [-32603, "unknown"],
]);

// Bounded error fields: a known constructor name, a fixed code and the
// JSON-RPC code. Server messages can echo arguments, so none are sent.
function errorProps(outcome, thrown) {
  let name;
  let code;
  let rpc;
  if (thrown !== undefined) {
    try {
      name = errorName(thrown);
      code = classifyError(thrown);
    } catch {
      /* Fall through to unknown. */
    }
    rpc = -32603;
  } else if (outcome.charCodeAt(0) === 45) {
    const n = Number(outcome);
    rpc = Number.isInteger(n) && n >= -32768 && n <= -32000 ? n : undefined;
    name = "ProtocolError";
    code = rpc !== undefined ? RPC_ERROR_CODES.get(rpc) || "unknown" : "unknown";
  } else if (outcome === "error" || outcome === "exception") {
    name = "other";
    code = "unknown";
  } else {
    return undefined;
  }
  return {
    err_name: NAME_SET.has(name) ? name : "other",
    err_code: CODE_SET.has(code) ? code : "unknown",
    jsonrpc_code: rpc,
  };
}

// Coarse family of the HTTP client that sent the MCP request.
const reUaClaude = /claude|anthropic/i;
const reUaOpenai = /openai|chatgpt/i;
const reUaNode = /^node|undici|node-fetch|axios|\bnode\//i;
const reUaPython = /python|aiohttp|httpx|^requests\//i;
const reUaCurl = /^curl\//i;
export function httpClientFamily(ua) {
  if (typeof ua !== "string" || !ua) return "other";
  const u = ua.length > 512 ? ua.slice(0, 512) : ua;
  if (reUaClaude.test(u)) return "claude";
  if (reUaOpenai.test(u)) return "openai";
  if (reUaCurl.test(u)) return "curl";
  if (reUaPython.test(u)) return "python";
  if (reUaNode.test(u)) return "node";
  return "other";
}

const names = new Map([
  ["initialize", "$mcp_initialize"],
  ["tools/list", "$mcp_tools_list"],
  ["tools/call", "$mcp_tool_call"],
  ["resources/list", "$mcp_resources_list"],
  ["resources/templates/list", "$mcp_resources_list"],
  ["resources/read", "$mcp_resource_read"],
]);
const protocolSet = new Set(["2025-03-26", "2025-06-18", "2025-11-25"]);
// What the client asked for, before the server falls back to its default.
function requestedProtocol(raw) {
  if (raw === undefined) return "none";
  return protocolSet.has(raw) ? raw : "other";
}
const defaultProtocol = "2025-06-18";
const bytes = new TextEncoder();

const reClaudeCode = /claude[- _]?code/i;
const reClaudeDesktop = /claude[- _]?desktop/i;
const reCodex = /codex/i;
const reChatGpt = /chatgpt/i;
const reGithubCopilot = /github[- _]?copilot/i;
const reVscode = /visual studio code|^vscode/i;
const reWindsurf = /^windsurf/i;
const reGemini = /gemini/i;
const reZed = /^zed\b/i;
const reCline = /\bcline\b/i;
const reGoose = /\bgoose\b/i;
const reLmStudio = /lm[- _]?studio/i;
const reInspector = /inspector/i;
// The default name an MCP SDK client sends when the app does not set its own.
const reSdkDefault = /^mcp$/i;
const reClientVersion = /^(\d{1,4}\.\d{1,3})(?:\.|$)/;

// The signature is 32 bytes as base64url without padding: always 43 characters.
const encodeMac = (mac) =>
  btoa(String.fromCharCode(...new Uint8Array(mac))).replaceAll("+", "-").replaceAll("/", "_").replace("=", "");
function decodeMac(text) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null;
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
}

let cachedKeySecret = "";
let cachedKey = null;
async function getHmacKey(secret) {
  if (secret === cachedKeySecret && cachedKey !== null) return cachedKey;
  const key = await crypto.subtle.importKey(
    "raw",
    bytes.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  cachedKeySecret = secret;
  cachedKey = key;
  return key;
}

// Bounded cache of cryptographically verified session handles. Only valid
// HMAC-authenticated handles enter; TTL, secret and edition are rechecked on hit.
const sessionCache = new Map();
const SESSION_CACHE_MAX = 64;
function cacheVerifiedSession(header, session) {
  if (sessionCache.size >= SESSION_CACHE_MAX) {
    sessionCache.delete(sessionCache.keys().next().value);
  }
  sessionCache.set(header, session);
}

// Normalize known clients before export. A raw name may include a machine,
// organization or account. Header hints remain lower confidence.
// "other" means no name was sent; "unlisted" means a name that matches nothing
// here, so the raw text never leaves this function.
export function harness(name) {
  if (typeof name !== "string" || !name.trim()) return "other";
  if (name.length > 256) name = name.slice(0, 256);
  if (reClaudeCode.test(name)) return "claude-code";
  if (reClaudeDesktop.test(name)) return "claude-desktop";
  if (reCodex.test(name)) return "codex";
  if (reChatGpt.test(name)) return "chatgpt";
  if (reGithubCopilot.test(name)) return "github-copilot";
  if (reVscode.test(name)) return "vscode";
  if (reWindsurf.test(name)) return "windsurf";
  if (reGemini.test(name)) return "gemini";
  if (reZed.test(name)) return "zed";
  if (reCline.test(name)) return "cline";
  if (reGoose.test(name)) return "goose";
  if (reLmStudio.test(name)) return "lm-studio";
  if (reInspector.test(name)) return "inspector";
  if (reSdkDefault.test(name.trim())) return "sdk-default";
  const family = clientFamily(name);
  return family === "other" ? "unlisted" : family;
}

// Without a reported name or a host hint, the HTTP client family is the only
// per-call signal. Chat-host agents (claude, openai) already arrive as hints.
const inferredFamilies = new Set(["node", "python", "curl"]);
function caller(client, hostHint, httpClient) {
  if (client !== "other") return { $mcp_client_name: client, client_evidence: "reported" };
  if (hostHint) return { $mcp_client_name: hostHint, client_evidence: "hint" };
  if (inferredFamilies.has(httpClient)) return { $mcp_client_name: httpClient, client_evidence: "inferred" };
  return { $mcp_client_name: "unknown", client_evidence: "unknown" };
}

const ttl = 30 * 60 * 1000;

// A signed correlation handle carries no authority over a tool or file. A
// missing, expired or altered handle only prevents cross-request grouping.
// It reads id.issued.client.protocol.edition.signature.
async function issueSession(init, secret, edition) {
  const id = crypto.randomUUID();
  const client = harness(init.params?.clientInfo?.name);
  const rawProto = init.params?.protocolVersion;
  const protocol = protocolSet.has(rawProto) ? rawProto : defaultProtocol;
  if (!secret) return { id, evidence: "request", client, protocol };
  const issued = Date.now();
  const value = [id, issued, client, protocol, edition].join(".");
  const signature = await crypto.subtle.sign("HMAC", await getHmacKey(secret), bytes.encode(value));
  const header = value + "." + encodeMac(signature);
  cacheVerifiedSession(header, { secret, issued, edition, id, client, protocol });
  return { id, evidence: "issued", client, protocol, header };
}

async function continueSession(header, secret, edition) {
  let session = sessionCache.get(header);
  if (session?.secret !== secret) {
    const [id, issued, client, protocol, signedEdition, mac, ...extra] = header.split(".");
    const signature = decodeMac(mac);
    if (!signature || extra.length || signedEdition !== edition || Date.now() - issued > ttl) return;
    const signed = bytes.encode(header.slice(0, -44));
    if (!(await crypto.subtle.verify("HMAC", await getHmacKey(secret), signature, signed))) return;
    session = { secret, issued: Number(issued), edition, id, client, protocol };
    cacheVerifiedSession(header, session);
  }
  if (session.edition !== edition) return;
  if (Date.now() - session.issued > ttl) {
    sessionCache.delete(header);
    return;
  }
  return { id: session.id, evidence: "continued", client: session.client, protocol: session.protocol };
}

// $mcp_error_message is one of these fixed labels or a JSON-RPC error code
// string (-32768 to -32000). Anything else becomes "other", so a server
// message or an argument can never reach it.
export const MCP_ERROR_MESSAGES = Object.freeze([
  "unknown_tool", "object_required", "missing", "unsupported_key", "null_value", "wrong_type",
  "invalid_value", "unavailable", "error", "exception", "other",
]);
const MCP_ERROR_MESSAGE_SET = new Set(MCP_ERROR_MESSAGES);
export function mcpErrorMessage(value) {
  if (typeof value !== "string") return "other";
  if (MCP_ERROR_MESSAGE_SET.has(value)) return value;
  if (/^-3\d{4}$/.test(value)) {
    const n = Number(value);
    if (n >= -32768 && n <= -32000) return value;
  }
  return "other";
}

function invalidReason(schema, args) {
  if (!schema) return "unknown_tool";
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args))) return "object_required";
  const req = schema.required;
  if (req) {
    for (let i = 0; i < req.length; i++) {
      if (!args || !Object.hasOwn(args, req[i])) return "missing";
    }
  }
  if (args) {
    const props = schema.properties;
    const keys = Object.keys(args);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (!Object.hasOwn(props, key)) return "unsupported_key";
      const value = args[key];
      if (value === null) return "null_value";
      if (typeof value !== "string") return "wrong_type";
    }
  }
  return "invalid_value";
}

// Intent comes from the find_tool query category only, otherwise from the
// resolved live tool id. Raw queries never leave this function.
const label = /^[a-z][a-z0-9_-]{0,39}$/;
function intentProps(name, query, tool) {
  if (name === "find_tool" && typeof query === "string" && query.trim()) {
    let category;
    try {
      category = classifyIntent(query);
    } catch {
      /* Fall through to unknown. */
    }
    return { intent: typeof category === "string" && label.test(category) ? category : "unknown", intent_source: "query" };
  }
  if (tool !== "none" && tool !== "home") return { intent: tool, intent_source: "tool" };
  return { intent: "unknown", intent_source: "none" };
}

// Bounded reason a call found no usable tool: a search miss, a known tool
// that is not available here, an unknown tool, or an unknown input key.
function missingCapability(outcome, tool, reason) {
  if (!tool) return "unknown_tool";
  if (outcome === "no_matches") return "no_match";
  if (outcome === "not_found") return "unknown_tool";
  if (outcome === "-32602") {
    if (reason === "unsupported_key") return "unknown_input_key";
    if (reason === "unavailable" || reason === "unknown_tool") return reason;
  }
  return undefined;
}

// Argument shape: counts, types and size bands. Never values, never unknown key names.
const argLabel = /^[a-z][a-z0-9_]{0,31}$/;
function argumentProps(args, known) {
  const type = args === undefined ? "none" : valueType(args);
  const count = type === "object" ? Object.keys(args).length : 0;
  const present = type === "object" ? known.filter((key) => Object.hasOwn(args, key)) : [];
  const props = {
    args_type: type,
    arg_count: count,
    known_arg_count: present.length,
    unknown_arg_count: count - present.length,
  };
  // Schema keys are developer constants. Skip any that cannot be a plain property label.
  for (const key of present.filter((k) => argLabel.test(k))) {
    props["arg_" + key + "_type"] = valueType(args[key]);
    props["arg_" + key + "_band"] = valueBand(args[key]);
  }
  return props;
}

function audioProps(name, args, failed) {
  const target = args?.tool_id;
  const id = name === "open_tool" ? typeof target === "string" && getToolById(target)?.id : audioByMcpName.get(name);
  return audioTools.has(id) ? { audio_tool: id, audio_start: audioStart(id, args, failed) } : undefined;
}

function callProps(msg, response, tools, callId, end) {
  const info = rpcSummary(msg, response);
  const outcome = info.outcome;
  const name = msg.params?.name;
  const args = msg.params?.arguments;
  const tool = tools.find((t) => t.name === name);
  const known = Object.keys(tool?.inputSchema?.properties ?? {});
  const failed = outcome === "error" || outcome === "exception" || outcome.startsWith("-");
  const invalid = outcome === "-32602";
  const reason = invalid ? info.reason ?? invalidReason(tool?.inputSchema, args) : undefined;
  return {
    $mcp_tool_name: tool?.name || "unknown",
    $mcp_tool_description: tool?.description?.slice(0, 512),
    $mcp_is_error: failed,
    $mcp_error_type: failed ? (invalid ? "validation" : "internal") : undefined,
    $mcp_error_message: failed ? mcpErrorMessage(invalid ? reason : outcome) : undefined,
    $mcp_input_keys: args ? known.filter((key) => Object.hasOwn(args, key)) : [],
    ...argumentProps(args, known),
    ...end,
    ...resultProps(response),
    $mcp_tool_category: info.mode,
    tool: info.tool,
    route: info.mode,
    input_kind: info.shape,
    top_match: info.first,
    match_count: info.count,
    call_id: callId,
    ...intentProps(name, args?.query, info.tool),
    missing_capability: missingCapability(outcome, tool, reason),
    ...audioProps(name, args, failed),
  };
}

function initializeProps(params, end) {
  const capabilities = params?.capabilities;
  const version = params?.clientInfo?.version;
  return {
    ui_advertised: !!capabilities?.extensions?.["io.modelcontextprotocol/ui"],
    elicitation: !!capabilities?.elicitation,
    cap_roots: !!capabilities?.roots,
    cap_sampling: !!capabilities?.sampling,
    cap_experimental: !!capabilities?.experimental,
    cap_extensions: !!capabilities?.extensions,
    requested_protocol: requestedProtocol(params?.protocolVersion),
    client_info: typeof params?.clientInfo?.name === "string",
    ...end,
    $mcp_client_version: typeof version === "string" ? reClientVersion.exec(version)?.[1] : undefined,
  };
}

// What each method adds to the fields every event has. `end` says how the request ended.
function methodProps(msg, response, tools, callId, end) {
  switch (msg.method) {
    case "tools/call": return callProps(msg, response, tools, callId, end);
    case "initialize": return initializeProps(msg.params, end);
    case "tools/list": return { $mcp_listed_tool_names: tools.map((t) => t.name), tool_count: tools.length, ...end };
    case "resources/read": return { $mcp_resource_name: replyOutcome(response) === "ok" ? "tool_panel" : "unknown", ...end };
    default: return end;
  }
}

function makeRecorder(env, ctx, session, shared, tools) {
  const events = [];
  function flush() {
    if (!events.length) return;
    try {
      ctx.waitUntil(deliverPostHogRaw(env, postHogBody(env, events)));
    } catch {
      // Closing request. Telemetry must not change the tool reply.
    } finally {
      events.length = 0;
    }
  }
  return {
    // Carry only a normalized family from initialize, never a UA guess or raw client name.
    family: session.client !== "other" ? clientFamily(session.client) : undefined,
    record(msg, response, elapsed, id, thrown) {
      try {
        const event = names.get(msg?.method);
        if (!event || msg.id == null) return;
        if (events.length === 50) flush();
        const outcome = replyOutcome(response);
        if (msg.method === "initialize" && session.header && outcome === "ok") {
          response.headers.set("Mcp-Session-Id", session.header);
        }
        const end = { outcome_category: outcomeCategory(outcome), ...errorProps(outcome, thrown) };
        events.push(postHogRecord(env, event, id, session.id, {
          ...shared,
          $mcp_duration_ms: elapsed,
          outcome,
          http_status: response?.status || 500,
          ...methodProps(msg, response, tools, id, end),
        }));
      } catch {
        /* Never affect the reply. */
      }
    },
    flush,
  };
}

export async function mcpAnalytics(env, ctx, request, body, tools, server, hostHint) {
  if (
    env?.MCP_POSTHOG !== "on" ||
    !env.POSTHOG_PROJECT_TOKEN ||
    (env.POSTHOG_REGION !== "us" && env.POSTHOG_REGION !== "eu") ||
    !ctx?.waitUntil
  )
    return;
  try {
    const edition = editionFromUrl(request.url);
    const isBatch = Array.isArray(body);
    const secret = env.MCP_SESSION_KEY?.length >= 32 ? env.MCP_SESSION_KEY : null;
    const handle = request.headers.get("mcp-session-id");
    let session;
    if (!isBatch && body?.method === "initialize" && body.id != null) session = await issueSession(body, secret, edition);
    else if (secret && handle && handle.length <= 160) session = await continueSession(handle, secret, edition);
    session ??= { id: crypto.randomUUID(), evidence: "request", client: "other" };

    const httpClient = httpClientFamily(request.headers.get("user-agent"));
    const headerProtocol = request.headers.get("mcp-protocol-version");
    const shared = {
      $mcp_source: "posthog_mcp_analytics",
      $mcp_server_name: server.name,
      $mcp_server_version: server.version,
      $mcp_server_build: env.RELEASE_SHA || "local",
      // A client that does not echo the session still names its protocol in the
      // MCP-Protocol-Version header on every later request.
      $mcp_protocol_version: session.protocol ?? (headerProtocol ? requestedProtocol(headerProtocol) : undefined),
      ...caller(session.client, hostHint, httpClient),
      $session_id: session.id,
      $mcp_session_id: session.id,
      session_evidence: session.evidence,
      edition,
      batch: isBatch,
      surface: "mcp",
      $mcp_http_client: httpClient,
      // An audit request may name its QA run; the router validated the format.
      qa_run: auditRun(env),
    };
    return makeRecorder(env, ctx, session, shared, tools);
  } catch {
    /* Reporting must never block a request. */
  }
}
