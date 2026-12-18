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

async function run(entries, { env: e = env, headers = {} } = {}) {
  const bodies = [];
  const pending = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (_, init) => (bodies.push(init.body), new Response("{}"));
  try {
    const request = new Request("https://tooldrawer.test/mcp", { method: "POST", headers });
    const body = entries.length === 1 ? entries[0][0] : entries.map(([m]) => m);
    const a = await mcpAnalytics(e, { waitUntil: (p) => pending.push(p) }, request, body, tools, server);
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
  const { raw, events } = await run([
    [call(1, "read_aloud", { text: "hello" }), undefined, 4, thrown],
    [call(2, "read_aloud", { text: "hello" }), undefined, 4, odd],
  ]);
  assert.ok(!raw.includes(CANARY));
  assert.ok(!raw.includes("Cannot read"));
  const [a, b] = events.map((e) => e.properties);
  assert.deepEqual([a.outcome, a.outcome_category, a.err_name, a.err_code, a.jsonrpc_code], ["exception", "exception", "TypeError", "timeout", -32603]);
  assert.equal(a.http_status, 500);
  assert.equal(a.$mcp_is_error, true);
  assert.ok(ERROR_NAMES.includes(b.err_name) && ERROR_CODES.includes(b.err_code));
  assert.equal(b.err_name, "Error");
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
