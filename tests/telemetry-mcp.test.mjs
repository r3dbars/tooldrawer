// Every MCP request is traceable by shape, latency, result and error, with no
// argument values, unknown key names or server error messages in the sink.
import test from "node:test";
import assert from "node:assert/strict";
import {
  httpClientFamily,
  mcpAnalytics,
  noteToolResult,
  TOOL_RESULT_DATA,
  TOOL_RESULT_PANEL,
} from "../src/worker/mcp-analytics.js";
import { tagReply } from "../src/worker/observability.js";
import { ERROR_CODES, ERROR_NAMES } from "../src/telemetry/vocab.js";

const env = { MCP_POSTHOG: "on", POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us" };
const tools = [
  { name: "read_aloud", description: "Voice", inputSchema: { required: ["text"], properties: { text: {}, voice: {} } } },
  { name: "find_tool", description: "Find", inputSchema: { properties: { query: {} } } },
  { name: "open_tool", description: "Open", inputSchema: { required: ["tool_id"], properties: { tool_id: {}, text: {} } } },
];
const server = { name: "tooldrawer-test", version: "1.0.0" };
const CANARY = "sk_canary_Zq81_private_script_";
const panel = () => noteToolResult(tagReply(new Response("{}"), { structuredContent: {}, _meta: { ui: {} } }), TOOL_RESULT_PANEL);
const data = (sc) => noteToolResult(tagReply(new Response("{}"), { structuredContent: sc }), TOOL_RESULT_DATA);
const rpcError = (code, reason) => tagReply(new Response("{}"), null, code, reason);

async function run(entries, { env: e = env, headers = {}, list = tools, from = server } = {}) {
  const bodies = [];
  const pending = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_, init) => (bodies.push(init.body), new Response("{}"));
  try {
    const request = new Request("https://tooldrawer.test/mcp", { method: "POST", headers });
    const body = entries.length === 1 ? entries[0][0] : entries.map(([m]) => m);
    const a = await mcpAnalytics(e, { waitUntil: (p) => pending.push(p) }, request, body, list, from);
    for (const [msg, response, elapsed = 3, thrown] of entries) a.record(msg, response, elapsed, crypto.randomUUID(), thrown);
    a.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  return { raw: bodies.join("\n"), events: bodies.flatMap((b) => JSON.parse(b).batch) };
}

const call = (id, name, args) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

test("a long secret-like argument leaves only type and size bands", async () => {
  const secret = CANARY + "x".repeat(20000);
  const { raw, events } = await run([[call(1, "read_aloud", { text: secret, voice: CANARY }), panel(), 12]]);
  assert.ok(!raw.includes(CANARY), "argument value leaked");
  const p = events[0].properties;
  assert.equal(p.args_type, "object");
  assert.equal(p.arg_count, 2);
  assert.equal(p.known_arg_count, 2);
  assert.equal(p.unknown_arg_count, 0);
  assert.equal(p.arg_text_type, "string");
  assert.equal(p.arg_text_band, ">10000");
  assert.equal(p.arg_voice_type, "string");
  assert.equal(p.arg_voice_band, "1-100");
  assert.deepEqual(p.$mcp_input_keys, ["text", "voice"]);
});

test("size bands cover each boundary", async () => {
  const cases = [["", "0"], ["a", "1-100"], ["a".repeat(100), "1-100"], ["a".repeat(101), "101-1000"],
    ["a".repeat(1000), "101-1000"], ["a".repeat(1001), "1001-10000"], ["a".repeat(10000), "1001-10000"], ["a".repeat(10001), ">10000"]];
  const { events } = await run(cases.map(([text], i) => [call(i + 1, "read_aloud", { text }), panel()]));
  assert.deepEqual(events.map((e) => e.properties.arg_text_band), cases.map(([, b]) => b));
});

test("unknown argument keys are counted, never named", async () => {
  const key = "canary_key_" + CANARY;
  const args = { text: "hi", [key]: CANARY, other_canary_key: [1, 2, 3] };
  const { raw, events } = await run([[call(1, "read_aloud", args), rpcError(-32602, "unsupported_key")]]);
  assert.ok(!raw.includes("canary_key"), "unknown key leaked");
  assert.ok(!raw.includes(CANARY));
  const p = events[0].properties;
  assert.equal(p.arg_count, 3);
  assert.equal(p.known_arg_count, 1);
  assert.equal(p.unknown_arg_count, 2);
  assert.equal(p.outcome_category, "invalid_params");
});

test("non-string known values report a type and a bounded size, not the value", async () => {
  const { raw, events } = await run([
    [call(1, "find_tool", { query: { nested: CANARY } }), rpcError(-32602)],
    [call(2, "find_tool", { query: [CANARY, CANARY] }), rpcError(-32602)],
    [call(3, "find_tool", { query: 42 }), rpcError(-32602)],
    [call(4, "find_tool", "just a string " + CANARY), rpcError(-32602)],
    [call(5, "unknown_tool_" + CANARY, { a: 1 }), rpcError(-32602, "unknown_tool")],
  ]);
  assert.ok(!raw.includes(CANARY));
  const p = events.map((e) => e.properties);
  assert.deepEqual([p[0].arg_query_type, p[0].arg_query_band], ["object", "1-100"]);
  assert.deepEqual([p[1].arg_query_type, p[1].arg_query_band], ["array", "1-100"]);
  assert.deepEqual([p[2].arg_query_type, p[2].arg_query_band], ["number", undefined]);
  assert.deepEqual([p[3].args_type, p[3].arg_count], ["string", 0]);
  assert.deepEqual([p[4].arg_count, p[4].unknown_arg_count, p[4].$mcp_tool_name], [1, 1, "unknown"]);
});

test("JSON-RPC errors carry a bounded name, code and JSON-RPC code, never the message", async () => {
  const { events } = await run([
    [call(1, "read_aloud", { text: "x", voice: "nobody" }), rpcError(-32602)],
    [{ jsonrpc: "2.0", id: 2, method: "resources/read", params: {} }, rpcError(-32601)],
  ]);
  const [a, b] = events.map((e) => e.properties);
  assert.deepEqual([a.err_name, a.err_code, a.jsonrpc_code, a.$mcp_is_error], ["ProtocolError", "bad_format", -32602, true]);
  assert.deepEqual([b.err_name, b.err_code, b.jsonrpc_code, b.outcome_category], ["ProtocolError", "not_supported", -32601, "rpc_error"]);
});

test("thrown exceptions record err_name and err_code but no message", async () => {
  const thrown = new TypeError("Cannot read properties of undefined (reading '" + CANARY + "') timed out");
  const odd = Object.assign(new Error(CANARY), { name: CANARY });
  const unreadable = { get name() { throw new Error(CANARY); } };
  const { raw, events } = await run([
    [call(1, "read_aloud", { text: "hello" }), undefined, 4, thrown],
    [call(2, "read_aloud", { text: "hello" }), undefined, 4, odd],
    [call(3, "read_aloud", { text: "hello" }), undefined, 4, unreadable],
  ]);
  assert.ok(!raw.includes(CANARY));
  assert.ok(!raw.includes("Cannot read"));
  const [a, b, c] = events.map((e) => e.properties);
  assert.deepEqual([a.outcome, a.outcome_category, a.err_name, a.err_code, a.jsonrpc_code], ["exception", "exception", "TypeError", "timeout", -32603]);
  assert.equal(a.http_status, 500);
  assert.equal(a.$mcp_is_error, true);
  assert.ok(ERROR_NAMES.includes(b.err_name) && ERROR_CODES.includes(b.err_code));
  assert.equal(b.err_name, "Error");
  assert.deepEqual([c?.err_name, c?.err_code], ["other", "unknown"], "a value that throws when it is read still makes a report");
});

test("latency and result shape are present on successful calls", async () => {
  const { events } = await run([
    [call(1, "open_tool", { tool_id: "voice" }), panel(), 17],
    [call(2, "find_tool", { query: "audio" }), data({ readyNow: [{ id: "voice" }] }), 0],
  ]);
  const [a, b] = events.map((e) => e.properties);
  assert.equal(a.$mcp_duration_ms, 17);
  assert.equal(b.$mcp_duration_ms, 0);
  assert.deepEqual(
    [a.outcome_category, a.result_block_count, a.result_text_blocks, a.result_resource_blocks, a.result_image_blocks, a.result_structured, a.result_ui_meta],
    ["panel", 1, 1, 0, 0, true, true],
  );
  assert.deepEqual([b.outcome_category, b.result_structured, b.result_ui_meta], ["search", true, false]);
  assert.equal(a.err_name, undefined);
});

test("initialize records requested protocol and capability presence", async () => {
  const init = {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: {
      protocolVersion: "1999-01-01",
      clientInfo: { name: "Claude Desktop " + CANARY, version: "2.4.1-" + CANARY },
      capabilities: { roots: { listChanged: true }, sampling: {}, extensions: { "io.modelcontextprotocol/ui": {} } },
    },
  };
  const { raw, events } = await run([[init, tagReply(new Response("{}"), {})]], {
    headers: { "user-agent": "Claude-User/1.0 " + CANARY },
  });
  assert.ok(!raw.includes(CANARY));
  const p = events[0].properties;
  assert.equal(p.$mcp_protocol_version, "2025-06-18");
  assert.equal(p.requested_protocol, "other");
  assert.deepEqual([p.cap_roots, p.cap_sampling, p.cap_extensions, p.cap_experimental, p.elicitation, p.ui_advertised], [true, true, true, false, false, true]);
  assert.equal(p.client_info, true);
  assert.equal(p.$mcp_client_version, "2.4");
  assert.equal(p.$mcp_http_client, "claude");
});

test("HTTP client family is a fixed label", () => {
  const cases = [
    ["Claude-User", "claude"], ["openai-mcp/1.0.0", "openai"], ["node", "node"], ["undici", "node"],
    ["python-httpx/0.27", "python"], ["curl/8.4.0", "curl"], ["Mozilla/5.0 " + CANARY, "other"], [null, "other"], ["", "other"],
  ];
  for (const [ua, family] of cases) assert.equal(httpClientFamily(ua), family, String(ua));
});

test("a server with no name and a tool with no input schema still send whole events", async () => {
  const nameless = await run([[{ jsonrpc: "2.0", id: 1, method: "tools/list" }, panel()]], { from: {} });
  assert.deepEqual(nameless.events.map((e) => e.event), ["$mcp_tools_list"]);
  const bare = await run([[call(1, "bare", { text: CANARY }), panel()]], { list: [{ name: "bare" }] });
  assert.ok(!bare.raw.includes(CANARY));
  assert.equal(bare.events.length, 1);
  const p = bare.events[0].properties;
  assert.deepEqual([p.$mcp_tool_name, p.arg_count, p.known_arg_count, p.unknown_arg_count], ["bare", 1, 0, 1]);
});

test("batches stay at 50 events per PostHog request and probes stay suppressed", async () => {
  const entries = Array.from({ length: 120 }, (_, i) => [call(i + 1, "read_aloud", { text: "hi" }), panel()]);
  const realFetch = globalThis.fetch;
  const sizes = [];
  const pending = [];
  globalThis.fetch = async (_, init) => (sizes.push(JSON.parse(init.body).batch.length), new Response("{}"));
  try {
    const a = await mcpAnalytics(env, { waitUntil: (p) => pending.push(p) }, new Request("https://tooldrawer.test/mcp", { method: "POST" }), entries.map(([m]) => m), tools, server);
    for (const [m, r] of entries) a.record(m, r, 1, crypto.randomUUID());
    a.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(sizes, [50, 50, 20]);
  const smoke = await run([[call(1, "read_aloud", { text: "hi" }), panel()]], { env: { ...env, PROBE: "smoke" } });
  assert.equal(smoke.events.length, 0);
  const audit = await run([[call(1, "read_aloud", { text: "hi" }), panel()]], { env: { ...env, PROBE: "audit", RELEASE_SHA: "abc" } });
  assert.deepEqual([audit.events[0].properties.release, audit.events[0].properties.audit_release], ["local", "abc"]);
});

// Client identity: a reported name is matched against a fixed list in the Worker. A name off the
// list is `unlisted`, kept apart from no name, and carried in the signed session so later calls
// keep it. A client that never echoes the session is labelled from its HTTP client family only,
// marked `inferred`. Names here are fictional.
const KEY = "k".repeat(40);
const keyed = { ...env, MCP_SESSION_KEY: KEY };
const initMsg = (name, protocolVersion = "2025-11-25") => ({
  jsonrpc: "2.0", id: 1, method: "initialize",
  params: { protocolVersion, ...(name !== undefined && { clientInfo: { name, version: "3.1.0" } }), capabilities: {} },
});

async function initialize(name, headers = {}) {
  const reply = tagReply(new Response("{}"), {});
  const { raw, events } = await run([[initMsg(name), reply]], { env: keyed, headers });
  return { raw, props: events[0].properties, session: reply.headers.get("Mcp-Session-Id") };
}

test("an unlisted client name is recorded as unlisted, never raw, and later calls keep it", async () => {
  const name = "Larkspur Desk " + CANARY;
  const init = await initialize(name, { "user-agent": "Larkspur/3.1 " + CANARY });
  assert.ok(!init.raw.includes(CANARY) && !init.raw.includes("Larkspur"));
  assert.deepEqual([init.props.$mcp_client_name, init.props.client_evidence, init.props.client_info], ["unlisted", "reported", true]);
  assert.ok(init.session && !init.session.includes("Larkspur"));
  const next = await run([[call(2, "read_aloud", { text: "hi" }), panel()]], { env: keyed, headers: { "mcp-session-id": init.session } });
  const p = next.events[0].properties;
  assert.deepEqual([p.$mcp_client_name, p.client_evidence, p.session_evidence], ["unlisted", "reported", "continued"]);
  assert.ok(!next.raw.includes("Larkspur"));
});

test("a client that sends no name stays unknown, apart from unlisted", async () => {
  for (const name of [undefined, "", "   "]) {
    const init = await initialize(name);
    assert.deepEqual([init.props.$mcp_client_name, init.props.client_evidence], ["unknown", "unknown"], JSON.stringify(name));
  }
});

test("listed agent clients get their own fixed label", async () => {
  const cases = [
    ["gemini-cli-mcp-client", "gemini"], ["Zed", "zed"], ["Cline", "cline"], ["goose", "goose"], ["LM Studio", "lm-studio"],
    ["mcp-inspector", "inspector"], ["mcp", "sdk-default"], ["windsurf-client", "windsurf"], ["Grok", "grok"],
    ["claude-code", "claude-code"], ["Cursor IDE", "cursor"], ["Example Other Agent", "unlisted"],
  ];
  for (const [name, label] of cases) {
    const init = await initialize(name);
    assert.equal(init.props.$mcp_client_name, label, name);
  }
});

test("without a session echo, the call names an inferred family and the header protocol", async () => {
  const sessionless = async (headers) => (await run([[call(1, "read_aloud", { text: "hi" }), panel()]], { env: keyed, headers })).events[0].properties;
  const node = await sessionless({ "user-agent": "node", "mcp-protocol-version": "2025-11-25" });
  assert.deepEqual([node.$mcp_client_name, node.client_evidence, node.session_evidence, node.$mcp_protocol_version, node.$mcp_http_client],
    ["node", "inferred", "request", "2025-11-25", "node"]);
  const py = await sessionless({ "user-agent": "python-httpx/0.28", "mcp-protocol-version": "1999-" + CANARY });
  assert.deepEqual([py.$mcp_client_name, py.client_evidence, py.$mcp_protocol_version], ["python", "inferred", "other"]);
  const hinted = await sessionless({ "user-agent": "Claude-User" });
  assert.deepEqual([hinted.client_evidence, hinted.$mcp_protocol_version], ["unknown", undefined],
    "run() passes no host hint; the router's hint path is covered by mcp-smoke");
  const browserish = await sessionless({ "user-agent": "Mozilla/5.0 " + CANARY });
  assert.deepEqual([browserish.$mcp_client_name, browserish.client_evidence], ["unknown", "unknown"]);
  const forged = await sessionless({ "user-agent": "curl/8.4.0", "mcp-session-id": "forged.session" });
  assert.deepEqual([forged.$mcp_client_name, forged.client_evidence, forged.session_evidence], ["curl", "inferred", "request"]);
  // A reported name always wins over the HTTP family.
  const init = await initialize("Codex Example", { "user-agent": "node" });
  assert.deepEqual([init.props.$mcp_client_name, init.props.client_evidence], ["codex", "reported"]);
});

test("a host hint still wins over an inferred family", async () => {
  const pending = [];
  const bodies = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_, init) => (bodies.push(init.body), new Response("{}"));
  try {
    const request = new Request("https://tooldrawer.test/mcp", { method: "POST", headers: { "user-agent": "node" } });
    const a = await mcpAnalytics(keyed, { waitUntil: (p) => pending.push(p) }, request, call(1, "read_aloud", { text: "hi" }), tools, server, "openai");
    a.record(call(1, "read_aloud", { text: "hi" }), panel(), 1, crypto.randomUUID());
    a.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  const p = JSON.parse(bodies[0]).batch[0].properties;
  assert.deepEqual([p.$mcp_client_name, p.client_evidence], ["openai", "hint"]);
});

test("the card ticket family follows the session: listed families by name, unlisted as other, none without a name", async () => {
  const family = async (name) => {
    const init = await initialize(name);
    const a = await mcpAnalytics(keyed, { waitUntil() {} }, new Request("https://tooldrawer.test/mcp", { method: "POST", headers: { "mcp-session-id": init.session } }),
      call(2, "read_aloud", { text: "hi" }), tools, server);
    return a.family;
  };
  assert.equal(await family("claude-code"), "claude");
  assert.equal(await family("Larkspur Desk"), "other");
  assert.equal(await family(undefined), undefined);
});

test("every recorded client name and evidence is in the schema vocabulary", async () => {
  const { MCP_CLIENT_NAMES, MCP_CLIENT_EVIDENCE } = await import("../src/worker/observability.js");
  const names = ["Claude", "claude-code", "Claude Desktop", "OpenAI", "ChatGPT", "codex", "Cursor", "GitHub Copilot", "Visual Studio Code",
    "windsurf", "gemini", "Zed", "Cline", "goose", "LM Studio", "inspector", "mcp", "Grok", "t3", "Example Agent", undefined];
  for (const name of names) {
    const { props } = await initialize(name);
    assert.ok(MCP_CLIENT_NAMES.includes(props.$mcp_client_name), String(name) + " -> " + props.$mcp_client_name);
    assert.ok(MCP_CLIENT_EVIDENCE.includes(props.client_evidence));
  }
  for (const label of [...MCP_CLIENT_NAMES, ...MCP_CLIENT_EVIDENCE]) assert.match(label, /^[a-z0-9][a-z0-9_-]{0,39}$/);
});
