import test from "node:test";
import assert from "node:assert/strict";
import { mcpAnalytics } from "../src/worker/mcp-analytics.js";
import { tagReply } from "../src/worker/observability.js";
import { TOOLS_CATALOG } from "../src/worker/catalog.js";

const live = TOOLS_CATALOG.find((t) => t.status === "live" && t.mcpToolName);
const env = { MCP_POSTHOG: "on", POSTHOG_PROJECT_TOKEN: "phc_test", POSTHOG_REGION: "us" };
const tools = [
  { name: "find_tool", description: "Find", inputSchema: { properties: { query: {} } } },
  { name: "open_tool", description: "Open", inputSchema: { required: ["tool_id"], properties: { tool_id: {}, text: {} } } },
  { name: live.mcpToolName, description: "Direct", inputSchema: { properties: { text: {} } } },
];
const ok = (structuredContent) => tagReply(new Response("{}"), { structuredContent });
const rejected = reason => tagReply(new Response("{}"), undefined, -32602, reason);

async function record(name, args, response) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (sent.push(JSON.parse(init.body)), new Response("{}"));
  const pending = [];
  try {
    const request = new Request("https://tooldrawer.test/mcp", { method: "POST" });
    const msg = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
    const a = await mcpAnalytics(env, { waitUntil: (p) => pending.push(p) }, request, msg, tools, { name: "t", version: "1" });
    a.record(msg, response, 5, crypto.randomUUID());
    a.flush();
    await Promise.all(pending);
  } finally {
    globalThis.fetch = realFetch;
  }
  return sent[0].batch[0].properties;
}

test("find_tool intent is a bounded category and never the raw query", async () => {
  const secret = "summarize my private contract for jane";
  const p = await record("find_tool", { query: secret }, ok({ readyNow: [] }));
  assert.equal(p.intent_source, "query");
  assert.match(p.intent, /^[a-z][a-z0-9_-]{0,39}$/);
  assert.equal(p.missing_capability, "no_match");
  assert.ok(!JSON.stringify(p).includes("contract"));
});

test("intent falls back to the live tool id, then unknown", async () => {
  const direct = await record(live.mcpToolName, {}, ok({}));
  assert.deepEqual([direct.intent, direct.intent_source, direct.missing_capability], [live.id, "tool", undefined]);
  const browse = await record("find_tool", { query: " " }, ok({ readyNow: [{ id: live.id }] }));
  assert.deepEqual([browse.intent, browse.intent_source], ["unknown", "none"]);
  const home = await record("open_tool", { tool_id: "home" }, ok({}));
  assert.equal(home.intent, "unknown");
});

test("missing capability separates misses, unavailable and unknown tools without raw keys", async () => {
  assert.equal((await record("open_tool", { tool_id: "later" }, ok({ status: "soon" }))).missing_capability, "unavailable");
  assert.equal((await record("open_tool", { tool_id: "nope" }, ok({ status: "not_found" }))).missing_capability, "unknown_tool");
  assert.equal((await record("open_tool", { tool_id: live.id }, rejected("unavailable"))).missing_capability, "unavailable");
  assert.equal((await record("open_tool", { tool_id: live.id, text: "ignored" }, rejected("unsupported_key"))).missing_capability, "unknown_input_key");
  assert.equal((await record("open_tool", { tool_id: "untagged" }, rejected("private canary"))).missing_capability, undefined);
  const unknown = await record("made_up_tool", {}, rejected());
  assert.deepEqual([unknown.missing_capability, unknown.intent], ["unknown_tool", "unknown"]);
  const key = await record("open_tool", { tool_id: live.id, secret_field_name: "x" }, rejected());
  assert.equal(key.missing_capability, "unknown_input_key");
  assert.ok(!JSON.stringify(key).includes("secret_field_name"));
});

test("large MCP batches preserve every call once, with no input values", async t => {
  const sent = [], pending = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    sent.push(JSON.parse(init.body).batch);
    return new Response("{}");
  });
  const messages = Array.from({length:113}, (_, id) => ({
    jsonrpc:"2.0", id, method:"tools/call", params:{name:"find_tool",arguments:{query:"PRIVATE_CANARY"}}
  }));
  const a = await mcpAnalytics(env, {waitUntil:p=>pending.push(p)}, new Request("https://tooldrawer.test/mcp"),
    messages, tools, {name:"t", version:"1"});
  const ids = messages.map(() => crypto.randomUUID());
  for (const msg of messages) a.record(msg, ok({readyNow:[]}), 5, ids[msg.id]);
  a.flush();
  a.flush();
  await Promise.all(pending);
  assert.deepEqual(sent.map(batch => batch.length), [50,50,13]);
  assert.deepEqual(sent.flat().map(row=>row.uuid), ids);
  assert.ok(!JSON.stringify(sent).includes("PRIVATE_CANARY"));
});
