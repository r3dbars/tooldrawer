import test from "node:test";
import assert from "node:assert/strict";
import { mcpResponse } from "../src/worker/mcp.js";
import { collect, deliverPostHogRaw, deliveryFailureStats, upstreamWaitStats } from "../src/worker/observability.js";

const audit = () => ({ PROBE: "audit", PROBE_RUN: crypto.randomUUID().replaceAll("-", "").slice(0, 10) });
const sink = { POSTHOG_PROJECT_TOKEN: "synthetic", POSTHOG_REGION: "us" };
const rpc = (method, params) => ({ jsonrpc: "2.0", id: 1, method, params });
const open = tool_id => rpc("tools/call", { name: "open_tool", arguments: { tool_id } });

async function measure(t, body, path = "/mcp") {
  const rows = [], events = [], pending = [];
  const env = { ...audit(), ...sink, MCP_METRICS: "on", MCP_POSTHOG: "on", MCP_USAGE: { writeDataPoint: p => rows.push(p.blobs) } };
  const url = new URL(path + "?td_probe=audit&td_qa_run=" + env.PROBE_RUN, "https://example.com");
  const request = new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const mock = t.mock.method(globalThis, "fetch", async (_, init) => {
    events.push(...JSON.parse(init.body).batch.map(e => e.properties));
    return new Response("{}");
  });
  try {
    const reply = await mcpResponse(request, env, { waitUntil: p => pending.push(p) }, url, url.href);
    await Promise.all(pending);
    for (const row of rows) assert.equal(row[10], env.PROBE_RUN);
    for (const event of events) assert.equal(event.qa_run, env.PROBE_RUN);
    assert.ok(!JSON.stringify([rows, events]).includes("private_canary"));
    return { rows, events, result: await reply.json() };
  } finally {
    mock.mock.restore();
  }
}

for (const path of ["/mcp", "/mcp/claude"]) {
  test(path + " counts only the tools actually listed", async t => {
    const { events, result } = await measure(t, [rpc("tools/list", []), { ...rpc("tools/list"), id: 2 }], path);
    assert.equal(result[0].error.code, -32602);
    const names = result[1].result.tools.map(tool => tool.name);
    assert.deepEqual(events.map(e => [e.tool_count, e.$mcp_listed_tool_names]), [[0, []], [names.length, names]]);
  });
}

test("open_tool aliases agree across both sinks and arbitrary input stays private", async t => {
  for (const [alias, id] of [[" TTS ", "voice"], ["transcribe_audio", "transcribe"], ["home", "home"], ["private_canary", "none"]]) {
    const { rows, events } = await measure(t, open(alias));
    assert.deepEqual([rows[0][2], events[0].tool], [id, id]);
  }
});

test("an unavailable voice panel starts no sample", async t => {
  const { events: [p], result } = await measure(t, open("voice"), "/mcp/claude");
  assert.equal(result.result.structuredContent.status, "not_found");
  assert.deepEqual([p.outcome, p.audio_tool, p.audio_start], ["not_found", "voice", "none"]);
});

test("a primitive has no method to classify as unsupported", async t => {
  const { rows } = await measure(t, "private_canary");
  assert.deepEqual(rows.map(r => [r[0], r[3], r[9]]), [["other", "-32600", "single"]]);
});

test("invalid batch members are measured once each alongside real methods", async t => {
  const { rows, result } = await measure(t, [null, false, 7, "private_canary", [], {}, rpc("ping")]);
  assert.equal(result.length, 7);
  assert.deepEqual(rows.map(r => [r[0], r[3], r[9]]), [
    ...Array(6).fill(["other", "-32600", "batch"]), ["ping", "ok", "batch"],
  ]);
});

test("a rejected batch envelope counts once without measuring unprocessed items", async t => {
  for (const body of [[], Array(51).fill(rpc("ping"))]) {
    const { rows, result } = await measure(t, body);
    assert.equal(result.error.code, -32600);
    assert.deepEqual(rows.map(r => [r[0], r[3], r[9]]), [["other", "-32600", "batch"]]);
  }
});

test("smoke requests enforce both limits without contributing to minute totals", async () => {
  const before = upstreamWaitStats();
  let calls = 0;
  const limiter = { limit: async () => ({ success: ++calls === 1 }) };
  const request = new Request("https://example.com/api/events", {
    method: "POST", headers: { origin: "https://example.com", "content-type": "application/json" }, body: "[{}]",
  });
  const reply = await collect(request, { PROBE: "smoke", APP_METRICS: "on", EVENT_IP_LIMIT: limiter, EVENT_LIMIT: limiter }, {});
  assert.equal(reply.status, 429);
  assert.equal(calls, 2);
  assert.deepEqual(upstreamWaitStats(), before);
});

test("a throwing logger cannot suppress a delivery loss", async t => {
  const before = deliveryFailureStats().posthog_5xx || 0;
  t.mock.method(console, "warn", () => { throw Error("logger unavailable"); });
  await deliverPostHogRaw({ ...sink, ...audit() }, "{}", async () => new Response(null, { status: 503 }));
  assert.equal(deliveryFailureStats().posthog_5xx, before + 1);
});
