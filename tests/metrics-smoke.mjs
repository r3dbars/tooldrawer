// Which requests the Worker counts, and that no request text reaches a count. Real routing and
// generated resources, in this process.
//
//   node tests/metrics-smoke.mjs   after npm run build:ui
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
import { readArgs } from "../scripts/args.mjs";

readArgs(null, import.meta);
// The only sink.
const points = [];
const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (point) => points.push(point) } };
const canary = "never-forward-this-string";
const request = (path, body, options = env) =>
  worker.fetch(
    new Request(
      "https://tooldrawer.app" + path,
      body ? { method: "POST", headers: { "content-type": "application/json", "user-agent": "OpenAI " + canary }, body } : {},
    ),
    options,
  );
const call = (name, args) => ({
  jsonrpc: "2.0",
  id: canary,
  method: "tools/call",
  params: { name, arguments: args },
});
const batch = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "Claude " + canary } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  call("find_tool", { query: "remove background" }),
  call("read_aloud", { text: canary }),
  call("open_tool", { tool_id: "cutout", note: canary }),
  call("open_tool", { tool_id: canary }),
  call("find_tool", { query: { trim: canary } }),
];
const body = JSON.stringify(batch);
const disabled = await request("/mcp", body, {});
assert.equal(points.length, 0);
const response = await request("/mcp", body);
assert.deepEqual(await response.json(), await disabled.json());
assert.deepEqual(
  points.map((p) => p.blobs[3]),
  ["ok", "notification", "matches", "panel_offered", "-32602", "not_found", "-32602"],
);
assert.equal(points[0].blobs[4], "claude");
assert.equal(points[2].blobs[7], "cutout");
assert.equal(points[3].blobs[2], "voice");
assert.equal(points[3].blobs[6], "prefill");
assert.ok(points.every((p) => p.blobs[9] === "batch"));
await request("/mcp/claude", JSON.stringify(call("transcribe_audio", {})));
assert.equal(points.at(-1).indexes[0], "focused");
assert.equal(points.at(-1).blobs[2], "transcribe");
await request("/mcp", "{");
assert.equal(points.at(-1).blobs[3], "-32700");
await request("/llms.txt?q=" + canary);
assert.equal(points.at(-1).blobs[1], "index");
await request("/cutout.md?q=" + canary);
assert.equal(points.at(-1).blobs[2], "cutout");
assert.ok(!JSON.stringify(points).includes(canary));
assert.equal((await request("/api/events", "[]")).status, 404);
console.log("MCP and discovery telemetry smoke passed.");

// A synthetic client can opt into neither the website nor panel and still have
// its protocol requests counted. Mock all outbound requests, even on failures.
const originalFetch = globalThis.fetch;
const sink = [];
const tasks = [];
const context = { waitUntil: (promise) => tasks.push(promise) };
const enabled = {
  MCP_POSTHOG: "on",
  MCP_SESSION_KEY: "ab".repeat(32),
  POSTHOG_REGION: "us",
  POSTHOG_PROJECT_TOKEN: "synthetic",
};
async function send(message, session, route = "/mcp", config = enabled) {
  const headers = session ? { "mcp-session-id": session } : {};
  const response = await worker.fetch(
    new Request("https://tooldrawer.app" + route, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(message) }),
    config,
    context,
  );
  await Promise.all(tasks.splice(0));
  return response;
}
try {
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://us.i.posthog.com/batch/");
    sink.push(...JSON.parse(init.body).batch);
    return new Response();
  };
  // Production release checks must not look like real sessions and tool usage.
  const probeEnv = { ...env, ...enabled, RELEASE_SHA: "test-release" };
  const n = points.length;
  for (const probe of ["smoke", "audit"]) {
    const res = await worker.fetch(new Request("https://tooldrawer.app/mcp", {
      method: "POST", headers: { "content-type": "application/json", "X-ToolDrawer-Probe": probe },
      body: JSON.stringify(call("transcribe_audio", {})),
    }), probeEnv, context);
    assert.ok((await res.json()).result._meta["tooldrawer/call"]);
    await Promise.all(tasks.splice(0));
    if (probe === "smoke") {
      assert.equal(points.length, n);
      assert.equal(sink.length, 0);
    }
  }
  assert.equal(points.at(-1).blobs[8], "audit-test-release");
  assert.equal(sink.length, 1);
  assert.equal(sink[0].properties.release, "local");
  assert.equal(sink.pop().properties.audit_release, "test-release");
  assert.equal(probeEnv.PROBE, undefined);
  const init = await send({
    ...batch[0],
    params: {
      clientInfo: { name: "Claude Desktop " + canary, version: "1.2.3-" + canary },
      capabilities: { extensions: { "io.modelcontextprotocol/ui": {} } },
    },
  });
  const handle = init.headers.get("mcp-session-id");
  assert.ok(handle);
  const list = await send({ jsonrpc: "2.0", id: 1, method: "tools/list" }, handle);
  const tools = (await list.json()).result.tools;
  const opened = await send(call("read_aloud", { text: canary }), handle);
  const result = (await opened.json()).result;
  assert.equal(result.structuredContent.text, canary);
  assert.equal(result._meta["tooldrawer/call"], sink.at(-1).properties.call_id);
  assert.deepEqual(
    sink.map((e) => e.event),
    ["$mcp_initialize", "$mcp_tools_list", "$mcp_tool_call"],
  );
  assert.deepEqual(
    sink[1].properties.$mcp_listed_tool_names,
    tools.map((t) => t.name),
  );
  const session = sink[0].properties.$session_id;
  assert.equal(sink[2].properties.$session_id, session);
  assert.equal(sink[2].properties.$mcp_client_name, "claude-desktop");
  assert.equal(sink[0].properties.$mcp_client_version, "1.2");
  assert.equal(sink[0].properties.ui_advertised, true);
  assert.deepEqual(sink[2].properties.$mcp_input_keys, ["text"]);
  assert.equal(sink[2].properties.$mcp_is_error, false);
  await send(
    [
      call("read_aloud", { text: canary, voice: null }),
      call("find_tool", { query: canary }),
      call(canary, { [canary]: canary }),
    ],
    handle,
  );
  assert.equal(sink[3].properties.$mcp_is_error, true);
  assert.equal(sink[3].properties.$mcp_error_type, "validation");
  assert.equal(sink[3].properties.$mcp_error_message, "null_value");
  assert.equal(sink[4].properties.route, "search");
  assert.equal(sink[5].properties.$mcp_tool_name, "unknown");
  for (const [header, path] of [
    [handle + "x", "/mcp"],
    [handle, "/mcp/claude"],
    [null, "/mcp"],
  ]) {
    await send(call("transcribe_audio", {}), header, path);
    assert.notEqual(sink.at(-1).properties.$session_id, session);
    assert.equal(sink.at(-1).properties.session_evidence, "request");
  }
  await send({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: canary } }, handle);
  assert.equal(sink.at(-1).event, "$mcp_resource_read");
  assert.ok(!JSON.stringify(sink).includes(canary));
  assert.ok(!JSON.stringify(sink).includes(handle));
  for (const e of sink) {
    assert.equal(e.properties.$mcp_source, "posthog_mcp_analytics");
    assert.equal(e.properties.$process_person_profile, false);
    assert.equal(e.properties.$geoip_disable, true);
  }
  const now = Date.now;
  try {
    Date.now = () => now() + 31 * 60 * 1000;
    const late = await send(call("transcribe_audio", {}), handle);
    assert.ok((await late.json()).result.structuredContent);
    assert.notEqual(sink.at(-1).properties.$session_id, session);
    assert.equal(sink.at(-1).properties.session_evidence, "request");
  } finally {
    Date.now = now;
  }
  const before = sink.length;
  const off = await send(call("read_aloud", { text: canary }), handle, "/mcp", { ...enabled, MCP_POSTHOG: "off" });
  assert.equal((await off.json()).result._meta["tooldrawer/call"], undefined);
  assert.equal(sink.length, before);
} finally {
  globalThis.fetch = originalFetch;
}
console.log("Native MCP telemetry smoke passed.");
