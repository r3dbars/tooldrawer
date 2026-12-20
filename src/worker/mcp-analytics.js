// PostHog MCP Analytics event contract. Only compiled tool names, descriptions,
// bounded categories and server-generated identifiers cross the boundary.
import { auditRun, clientFamily, deliverPostHogRaw, editionFromUrl, replyOutcome, rpcSummary } from "./observability.js";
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
    return typeof text === "string" && hasNonWhitespace(text) ? "chat_text" : "sample";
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

function resultPart(response) {
  const r = resultShapes.get(response);
  if (!r) return "";
  return (
    ',"result_block_count":' + (r.text + r.resource + r.image) +
    ',"result_text_blocks":' + r.text +
    ',"result_resource_blocks":' + r.resource +
    ',"result_image_blocks":' + r.image +
    ',"result_structured":' + (r.structured ? "true" : "false") +
    ',"result_ui_meta":' + (r.ui ? "true" : "false")
  );
}

// A fixed category for every protocol outcome.
function outcomeCategory(outcome) {
  switch (outcome) {
    case "panel_offered": return "panel";
    case "matches":
    case "no_matches": return "search";
    case "ok": return "ok";
    case "soon":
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
function errorPart(outcome, thrown) {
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
    return "";
  }
  if (!NAME_SET.has(name)) name = "other";
  if (!CODE_SET.has(code)) code = "unknown";
  return ',"err_name":"' + name + '","err_code":"' + code + '"' + (rpc !== undefined ? ',"jsonrpc_code":' + rpc : "");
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
const RESOLVED_UNDEFINED = Promise.resolve();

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

const B64_ENC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64_DEC = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) B64_DEC[B64_ENC.charCodeAt(i)] = i;

function encodeMac32(buf) {
  const b = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < 30; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    out +=
      B64_ENC[(n >> 18) & 63] +
      B64_ENC[(n >> 12) & 63] +
      B64_ENC[(n >> 6) & 63] +
      B64_ENC[n & 63];
  }
  const tail = (b[30] << 8) | b[31];
  return out + B64_ENC[(tail >> 10) & 63] + B64_ENC[(tail >> 4) & 63] + B64_ENC[(tail << 2) & 63];
}

function decodeMac43(str, start) {
  const out = new Uint8Array(32);
  let o = 0;
  for (let i = start, end = start + 40; i < end; i += 4) {
    const c0 = str.charCodeAt(i);
    const c1 = str.charCodeAt(i + 1);
    const c2 = str.charCodeAt(i + 2);
    const c3 = str.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) > 127) return null;
    const v0 = B64_DEC[c0];
    const v1 = B64_DEC[c1];
    const v2 = B64_DEC[c2];
    const v3 = B64_DEC[c3];
    if ((v0 | v1 | v2 | v3) < 0) return null;
    out[o++] = (v0 << 2) | (v1 >> 4);
    out[o++] = ((v1 & 15) << 4) | (v2 >> 2);
    out[o++] = ((v2 & 3) << 6) | v3;
  }
  const c0 = str.charCodeAt(start + 40);
  const c1 = str.charCodeAt(start + 41);
  const c2 = str.charCodeAt(start + 42);
  if ((c0 | c1 | c2) > 127) return null;
  const v0 = B64_DEC[c0];
  const v1 = B64_DEC[c1];
  const v2 = B64_DEC[c2];
  if ((v0 | v1 | v2) < 0) return null;
  out[30] = (v0 << 2) | (v1 >> 4);
  out[31] = ((v1 & 15) << 4) | (v2 >> 2);
  return out;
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
function cacheVerifiedSession(header, secret, issued, edition, id, client, protocol) {
  if (sessionCache.size >= SESSION_CACHE_MAX) {
    sessionCache.delete(sessionCache.keys().next().value);
  }
  const idJson = JSON.stringify(id);
  const clientJson = client !== "other" ? JSON.stringify(client) : null;
  const protocolPart = protocol !== undefined ? ',"$mcp_protocol_version":' + JSON.stringify(protocol) : "";
  const entry = { secret, issued, edition, id, idJson, client, clientJson, protocol, protocolPart };
  sessionCache.set(header, entry);
  return entry;
}

let cachedServer;
let cachedServerName;
let cachedServerVersion;
let cachedServerHead;
function getServerHead(server) {
  const name = server.name;
  const version = server.version;
  if (server === cachedServer && name === cachedServerName && version === cachedServerVersion) {
    return cachedServerHead;
  }
  cachedServer = server;
  cachedServerName = name;
  cachedServerVersion = version;
  cachedServerHead =
    '{"$mcp_source":"posthog_mcp_analytics","$mcp_server_name":' +
    JSON.stringify(name) +
    ',"$mcp_server_version":' +
    JSON.stringify(version) +
    ',"$mcp_server_build":';
  return cachedServerHead;
}

let cachedReleaseKey = Symbol();
let cachedServerBuildJson = '"local"';
let cachedPhReleaseJson = '"local"';
let cachedAuditSuffix = ',"release":"local","schema":1,"distinct_id":';
let cachedProdSuffix = ',"release":"local","schema":1,"distinct_id":';
function getReleaseFragments(rawRelease) {
  if (rawRelease !== cachedReleaseKey) {
    cachedReleaseKey = rawRelease;
    const serverBuild = rawRelease || "local";
    cachedServerBuildJson = JSON.stringify(serverBuild);
    cachedPhReleaseJson = cachedServerBuildJson;
    cachedProdSuffix = ',"release":' + cachedPhReleaseJson + ',"schema":1,"distinct_id":';
    cachedAuditSuffix =
      ',"release":"local"' +
      (rawRelease !== undefined ? ',"audit_release":' + JSON.stringify(rawRelease) : "") +
      ',"schema":1,"distinct_id":';
  }
}

let cachedTokenRaw;
let cachedBatchHead;
function getBatchHead(token) {
  if (token !== cachedTokenRaw) {
    cachedTokenRaw = token;
    cachedBatchHead = '{"api_key":' + JSON.stringify(token) + ',"batch":[';
  }
  return cachedBatchHead;
}

// Normalize known clients before export. A raw name may include a machine,
// organization or account. Header hints remain lower confidence.
// "other" means no name was sent; "unlisted" means a name that matches nothing
// here, so the raw text never leaves this function.
export function harness(name) {
  if (typeof name !== "string" || !hasNonWhitespace(name)) return "other";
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
const ttl = 30 * 60 * 1000;

// A signed correlation handle carries no authority over a tool or file. A
// missing, expired or altered handle only prevents cross-request grouping.
async function issueSession(init, secret, edition) {
  const id = crypto.randomUUID();
  const client = harness(init.params?.clientInfo?.name);
  const rawProto = init.params?.protocolVersion;
  const protocol = protocolSet.has(rawProto) ? rawProto : defaultProtocol;
  const key = await getHmacKey(secret);
  const issued = Date.now();
  const value = id + "." + issued + "." + client + "." + protocol + "." + edition;
  const signature = await crypto.subtle.sign("HMAC", key, bytes.encode(value));
  const header = value + "." + encodeMac32(signature);
  cacheVerifiedSession(header, secret, issued, edition, id, client, protocol);
  return { id, evidence: "issued", client, protocol, header };
}

async function verifySession(header, secret, edition, d1, d2, d3, d4, d5, issued, signature) {
  const key = await getHmacKey(secret);
  if (await crypto.subtle.verify("HMAC", key, signature, bytes.encode(header.slice(0, d5)))) {
    const id = header.slice(0, d1);
    const client = header.slice(d2 + 1, d3);
    const protocol = header.slice(d3 + 1, d4);
    const entry = cacheVerifiedSession(header, secret, issued, edition, id, client, protocol);
    return {
      id,
      idJson: entry.idJson,
      client,
      clientJson: entry.clientJson,
      protocol,
      protocolPart: entry.protocolPart,
      evidence: "continued",
    };
  }
  return { id: crypto.randomUUID(), evidence: "request", client: "other" };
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

function hasNonWhitespace(s) {
  if (s.length === 0) return false;
  const c0 = s.charCodeAt(0);
  if (c0 > 32 && c0 < 127) return true;
  return s.trim().length > 0;
}

// Intent comes from the find_tool query category only, otherwise from the
// resolved live tool id. Raw queries never leave this function.
const label = /^[a-z][a-z0-9_-]{0,39}$/;

// Bounded reason a call found no usable tool: a search miss, a known tool
// that is not available here, an unknown tool, or an unknown input key.
function missingCapability(outcome, tool, reason) {
  if (!tool) return "unknown_tool";
  if (outcome === "no_matches") return "no_match";
  if (outcome === "soon") return "unavailable";
  if (outcome === "not_found") return "unknown_tool";
  if (outcome === "-32602") {
    if (reason === "unsupported_key") return "unknown_input_key";
    if (reason === "unavailable" || reason === "unknown_tool") return reason;
  }
  return undefined;
}

const argLabel = /^[a-z][a-z0-9_]{0,31}$/;
const toolIndexCache = new WeakMap();
// Calls that tools/call still accepts but tools/list no longer shows, such as
// clip_proof (src/tools/call-modes.js). They are named in call events, not listed.
const aliasesByList = new WeakMap();
export function withAliases(tools, aliases) {
  aliasesByList.set(tools, aliases);
  return tools;
}
function getToolIndex(tools) {
  let index = toolIndexCache.get(tools);
  if (index && index.length === tools.length) return index;
  const len = tools.length;
  const byName = new Map();
  const listedNames = new Array(len);
  const all = [...tools, ...(aliasesByList.get(tools) ?? [])];
  for (let i = 0; i < all.length; i++) {
    const t = all[i];
    if (i < len) listedNames[i] = t.name;
    if (!byName.has(t.name)) {
      const propKeys = t.inputSchema ? Object.keys(t.inputSchema.properties || {}) : null;
      const propKeyJson = propKeys ? propKeys.map((k) => JSON.stringify(k)) : null;
      // Schema keys are developer constants. Skip any that cannot be a plain property label.
      const argPrefix = propKeys ? propKeys.map((k) => (argLabel.test(k) ? ',"arg_' + k : null)) : null;
      const desc = t.description?.slice(0, 512);
      byName.set(t.name, {
        tool: t,
        nameJson: JSON.stringify(t.name || "unknown"),
        descJson: desc !== undefined ? JSON.stringify(desc) : null,
        propKeys,
        propKeyJson,
        argPrefix,
      });
    }
  }
  index = { length: len, byName, listedNamesJson: JSON.stringify(listedNames) };
  toolIndexCache.set(tools, index);
  return index;
}

function makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient = "other", headerProtocol) {
  const reported = s.client !== "other";
  const isAudit = env.PROBE === "audit";
  getReleaseFragments(env.RELEASE_SHA);
  // A client that does not echo the session still names its protocol in the
  // MCP-Protocol-Version header on every later request.
  const protocol = s.protocol !== undefined ? s.protocol : headerProtocol;
  const protocolPart =
    s.protocolPart !== undefined
      ? s.protocolPart
      : protocol !== undefined
        ? ',"$mcp_protocol_version":' + JSON.stringify(protocol)
        : "";
  const inferred = !reported && !hostHint && inferredFamilies.has(httpClient);
  const clientJson = reported
    ? s.clientJson || JSON.stringify(s.client)
    : hostHint
      ? JSON.stringify(hostHint)
      : inferred
        ? '"' + httpClient + '"'
        : '"unknown"';
  const clientEvidence = reported ? "reported" : hostHint ? "hint" : inferred ? "inferred" : "unknown";
  const sessionIdJson = s.idJson || '"' + s.id + '"';
  const sessionHeader = s.header;

  // Pre-serialize the 13 shared leading and 5-6 shared trailing PostHog
  // properties once per request instead of per recorded event.
  const sharedPrefix =
    getServerHead(server) +
    cachedServerBuildJson +
    protocolPart +
    ',"$mcp_client_name":' +
    clientJson +
    ',"client_evidence":"' +
    clientEvidence +
    '","$session_id":' +
    sessionIdJson +
    ',"$mcp_session_id":' +
    sessionIdJson +
    ',"session_evidence":"' +
    s.evidence +
    '","edition":"' +
    edition +
    '","batch":' +
    (isBatch ? "true" : "false") +
    ',"surface":"mcp","$mcp_http_client":"' +
    httpClient +
    '"' +
    // An audit request may name its QA run; the router validated the format.
    (isAudit && auditRun(env) ? ',"qa_run":"' + auditRun(env) + '"' : "");

  const sharedSuffix =
    (isAudit ? cachedAuditSuffix : cachedProdSuffix) +
    sessionIdJson +
    ',"$process_person_profile":false,"$geoip_disable":true}}';

  const events = [];
  function flush() {
    if (!events.length) return;
    if (env.PROBE === "smoke") { events.length = 0; return; }
    try {
      const body = getBatchHead(env.POSTHOG_PROJECT_TOKEN) + events.join(",") + "]}";
      ctx.waitUntil(deliverPostHogRaw(env, body));
    } catch {
      // Closing request. Telemetry must not change the tool reply.
    } finally {
      events.length = 0;
    }
  }
  let toolIndex = null;

  return {
    // Carry only a normalized family from initialize, never a UA guess or raw client name.
    family: reported ? clientFamily(s.client) : undefined,
    record(msg, response, elapsed, id, thrown) {
      try {
        const method = msg?.method;
        const eventName = names.get(method);
        if (!eventName || msg.id == null) return;
        if (events.length === 50) flush();

        const idJson = id !== undefined ? JSON.stringify(id) : null;
        const head =
          '{"event":"' +
          eventName +
          (idJson !== null ? '","uuid":' + idJson : '"') +
          ',"properties":' +
          sharedPrefix +
          (elapsed !== undefined
            ? ',"$mcp_duration_ms":' +
              (typeof elapsed === "number" ? (Number.isFinite(elapsed) ? elapsed : "null") : JSON.stringify(elapsed))
            : "");
        const httpStatus = response?.status || 500;
        const statusPart =
          ',"http_status":' + (typeof httpStatus === "number" ? (Number.isFinite(httpStatus) ? httpStatus : "null") : JSON.stringify(httpStatus));

        if (method === "tools/call") {
          const info = rpcSummary(msg, response);
          const outcome = info.outcome;
          if (!toolIndex) toolIndex = getToolIndex(tools);
          const params = msg.params;
          const entry = toolIndex.byName.get(params?.name);
          const tool = entry?.tool;
          const args = params?.arguments;
          const failed = outcome === "error" || outcome === "exception" || outcome.charCodeAt(0) === 45;
          const invalid = outcome === "-32602";
          const reason = invalid ? info.reason ?? invalidReason(tool?.inputSchema, args) : undefined;
          let intent;
          let intentSource;
          const query = args?.query;
          if (params?.name === "find_tool" && typeof query === "string" && hasNonWhitespace(query)) {
            let category;
            try {
              category = classifyIntent(query);
            } catch {
              /* Fall through to unknown. */
            }
            intent = typeof category === "string" && label.test(category) ? category : "unknown";
            intentSource = "query";
          } else if (info.tool !== "none" && info.tool !== "home") {
            intent = info.tool;
            intentSource = "tool";
          } else {
            intent = "unknown";
            intentSource = "none";
          }
          let inputKeysJson = "[]";
          if (entry) {
            const propKeys = entry.propKeys;
            if (propKeys === null) void tool.inputSchema.properties;
            if (args && propKeys.length) {
              const propKeyJson = entry.propKeyJson;
              let acc = "";
              for (let i = 0; i < propKeys.length; i++) {
                if (Object.hasOwn(args, propKeys[i])) acc += (acc ? "," : "") + propKeyJson[i];
              }
              if (acc) inputKeysJson = "[" + acc + "]";
            }
          }
          // Argument shape: counts, types and size bands. Never values, never unknown key names.
          let argsType = "none";
          let argCount = 0;
          let knownCount = 0;
          let argShape = "";
          if (args !== undefined) {
            argsType = valueType(args);
            if (argsType === "object") {
              for (const k in args) {
                if (Object.hasOwn(args, k)) argCount++;
              }
              if (entry && entry.propKeys) {
                const propKeys = entry.propKeys;
                const argPrefix = entry.argPrefix;
                for (let i = 0; i < propKeys.length; i++) {
                  if (!Object.hasOwn(args, propKeys[i])) continue;
                  knownCount++;
                  const prefix = argPrefix[i];
                  if (prefix === null) continue;
                  const v = args[propKeys[i]];
                  const band = valueBand(v);
                  argShape += prefix + '_type":"' + valueType(v) + '"' + (band !== undefined ? prefix + '_band":"' + band + '"' : "");
                }
              }
            }
          }
          const outcomeJson = JSON.stringify(outcome);
          const errMsg = failed ? mcpErrorMessage(invalid ? reason : outcome) : undefined;
          const mc = missingCapability(outcome, tool, reason);
          let audio;
          if (params?.name === "open_tool") {
            const target = args?.tool_id;
            const id = typeof target === "string" && getToolById(target)?.id;
            if (audioTools.has(id)) audio = id;
          } else {
            audio = audioByMcpName.get(params?.name);
          }
          events.push(
            head +
              ',"outcome":' +
              outcomeJson +
              statusPart +
              ',"$mcp_tool_name":' +
              (entry ? entry.nameJson : '"unknown"') +
              (entry && entry.descJson !== null ? ',"$mcp_tool_description":' + entry.descJson : "") +
              ',"$mcp_is_error":' +
              (failed ? "true" : "false") +
              (failed ? (invalid ? ',"$mcp_error_type":"validation"' : ',"$mcp_error_type":"internal"') : "") +
              (errMsg !== undefined ? ',"$mcp_error_message":' + JSON.stringify(errMsg) : "") +
              ',"$mcp_input_keys":' +
              inputKeysJson +
              ',"args_type":"' +
              argsType +
              '","arg_count":' +
              argCount +
              ',"known_arg_count":' +
              knownCount +
              ',"unknown_arg_count":' +
              (argCount - knownCount) +
              argShape +
              ',"outcome_category":"' +
              outcomeCategory(outcome) +
              '"' +
              errorPart(outcome, thrown) +
              resultPart(response) +
              ',"$mcp_tool_category":"' +
              info.mode +
              '","tool":"' +
              info.tool +
              '","route":"' +
              info.mode +
              '","input_kind":"' +
              info.shape +
              '","top_match":"' +
              info.first +
              '","match_count":' +
              info.count +
              (idJson !== null ? ',"call_id":' + idJson : "") +
              ',"intent":"' +
              intent +
              '","intent_source":"' +
              intentSource +
              '"' +
              (mc !== undefined ? ',"missing_capability":"' + mc + '"' : "") +
              (audio !== undefined
                ? ',"audio_tool":"' + audio + '","audio_start":"' + audioStart(audio, args, failed) + '"'
                : "") +
              sharedSuffix,
          );
        } else if (method === "initialize") {
          const outcome = replyOutcome(response);
          const capabilities = msg.params?.capabilities;
          const version = msg.params?.clientInfo?.version;
          const m = typeof version === "string" ? reClientVersion.exec(version) : null;
          if (sessionHeader && outcome === "ok") response.headers.set("Mcp-Session-Id", sessionHeader);
          events.push(
            head +
              ',"outcome":' +
              JSON.stringify(outcome) +
              statusPart +
              ',"ui_advertised":' +
              (capabilities?.extensions?.["io.modelcontextprotocol/ui"] ? "true" : "false") +
              ',"elicitation":' +
              (capabilities?.elicitation ? "true" : "false") +
              ',"cap_roots":' +
              (capabilities?.roots ? "true" : "false") +
              ',"cap_sampling":' +
              (capabilities?.sampling ? "true" : "false") +
              ',"cap_experimental":' +
              (capabilities?.experimental ? "true" : "false") +
              ',"cap_extensions":' +
              (capabilities?.extensions ? "true" : "false") +
              ',"requested_protocol":"' +
              requestedProtocol(msg.params?.protocolVersion) +
              '","client_info":' +
              (typeof msg.params?.clientInfo?.name === "string" ? "true" : "false") +
              ',"outcome_category":"' +
              outcomeCategory(outcome) +
              '"' +
              errorPart(outcome, thrown) +
              (m ? ',"$mcp_client_version":"' + m[1] + '"' : "") +
              sharedSuffix,
          );
        } else if (method === "tools/list") {
          const outcome = replyOutcome(response);
          if (!toolIndex) toolIndex = getToolIndex(tools);
          events.push(
            head +
              ',"outcome":' +
              JSON.stringify(outcome) +
              statusPart +
              ',"$mcp_listed_tool_names":' +
              toolIndex.listedNamesJson +
              ',"tool_count":' +
              tools.length +
              ',"outcome_category":"' +
              outcomeCategory(outcome) +
              '"' +
              errorPart(outcome, thrown) +
              sharedSuffix,
          );
        } else if (method === "resources/read") {
          const outcome = replyOutcome(response);
          events.push(
            head +
              ',"outcome":' +
              JSON.stringify(outcome) +
              statusPart +
              ',"$mcp_resource_name":' +
              (outcome === "ok" ? '"tool_panel"' : '"unknown"') +
              ',"outcome_category":"' +
              outcomeCategory(outcome) +
              '"' +
              errorPart(outcome, thrown) +
              sharedSuffix,
          );
        } else {
          const outcome = replyOutcome(response);
          events.push(
            head +
              ',"outcome":' +
              JSON.stringify(outcome) +
              statusPart +
              ',"outcome_category":"' +
              outcomeCategory(outcome) +
              '"' +
              errorPart(outcome, thrown) +
              sharedSuffix,
          );
        }
      } catch {
        /* Never affect the reply. */
      }
    },
    flush,
  };
}

async function finishAsync(sessionPromise, env, ctx, edition, isBatch, tools, server, hostHint, httpClient, headerProtocol) {
  try {
    const s = await sessionPromise;
    return makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient, headerProtocol);
  } catch {
    return;
  }
}

export function mcpAnalytics(env, ctx, request, body, tools, server, hostHint) {
  if (
    env?.MCP_POSTHOG !== "on" ||
    !env.POSTHOG_PROJECT_TOKEN ||
    (env.POSTHOG_REGION !== "us" && env.POSTHOG_REGION !== "eu") ||
    !ctx?.waitUntil
  )
    return RESOLVED_UNDEFINED;
  try {
    const edition = editionFromUrl(request.url);
    const isBatch = Array.isArray(body);
    const init = !isBatch && body?.method === "initialize" && body.id != null ? body : null;
    const secret = env.MCP_SESSION_KEY;
    const httpClient = httpClientFamily(request.headers.get("user-agent"));
    const rawHeaderProto = init ? undefined : request.headers.get("mcp-protocol-version");
    const headerProtocol = rawHeaderProto ? (protocolSet.has(rawHeaderProto) ? rawHeaderProto : "other") : undefined;

    if (init) {
      if (!secret || secret.length < 32) {
        const rawProto = init.params?.protocolVersion;
        const s = {
          id: crypto.randomUUID(),
          evidence: "request",
          client: harness(init.params?.clientInfo?.name),
          protocol: protocolSet.has(rawProto) ? rawProto : defaultProtocol,
        };
        return Promise.resolve(makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient, headerProtocol));
      }
      return finishAsync(issueSession(init, secret, edition), env, ctx, edition, isBatch, tools, server, hostHint, httpClient, headerProtocol);
    }

    if (secret && secret.length >= 32) {
      const header = request.headers.get("mcp-session-id");
      if (header && header.length <= 160) {
        const cached = sessionCache.get(header);
        if (cached && cached.secret === secret) {
          if (cached.edition === edition) {
            if (!(Date.now() - cached.issued > ttl)) {
              const s = {
                id: cached.id,
                idJson: cached.idJson,
                client: cached.client,
                clientJson: cached.clientJson,
                protocol: cached.protocol,
                protocolPart: cached.protocolPart,
                evidence: "continued",
              };
              return Promise.resolve(makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient, headerProtocol));
            }
            sessionCache.delete(header);
          }
          const s = { id: crypto.randomUUID(), evidence: "request", client: "other" };
          return Promise.resolve(makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient, headerProtocol));
        }

        const d1 = header.indexOf(".");
        const d2 = d1 !== -1 ? header.indexOf(".", d1 + 1) : -1;
        const d3 = d2 !== -1 ? header.indexOf(".", d2 + 1) : -1;
        const d4 = d3 !== -1 ? header.indexOf(".", d3 + 1) : -1;
        const d5 = d4 !== -1 ? header.indexOf(".", d4 + 1) : -1;
        if (
          d5 !== -1 &&
          header.length - d5 === 44 &&
          d5 - d4 - 1 === edition.length &&
          header.startsWith(edition, d4 + 1)
        ) {
          const issued = Number(header.slice(d1 + 1, d2));
          if (!(Date.now() - issued > ttl)) {
            const signature = decodeMac43(header, d5 + 1);
            if (signature) {
              return finishAsync(
                verifySession(header, secret, edition, d1, d2, d3, d4, d5, issued, signature),
                env,
                ctx,
                edition,
                isBatch,
                tools,
                server,
                hostHint,
                httpClient,
                headerProtocol,
              );
            }
          }
        }
      }
    }

    const s = { id: crypto.randomUUID(), evidence: "request", client: "other" };
    return Promise.resolve(makeRecorder(env, ctx, edition, isBatch, s, tools, server, hostHint, httpClient, headerProtocol));
  } catch {
    return RESOLVED_UNDEFINED;
  }
}
