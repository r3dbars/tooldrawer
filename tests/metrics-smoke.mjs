// Real Worker routing and generated resources. The only sink is this array.
import assert from "node:assert/strict";
import worker from "../src/worker/index.js";
const points = [];
const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (point) => points.push(point) } };
const canary = "never-forward-this-string";
const request = (path, body, options = env) =>
  worker.fetch(
    new Request(
      "https://tooldrawer.app" + path,
      body ? { method: "POST", headers: { "user-agent": "OpenAI " + canary }, body } : {},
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
  call("open_tool", { tool_id: "extract", hint: canary }),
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
await request("/redact.md?q=" + canary);
assert.equal(points.at(-1).blobs[2], "redact");
assert.ok(!JSON.stringify(points).includes(canary));
assert.equal((await request("/api/events", "[]")).status, 404);
console.log("MCP and discovery telemetry smoke passed.");
