// Request-level guards in the Worker: the www redirect and which ui:// resources /mcp serves.
import test from "node:test";
import assert from "node:assert/strict";

const { default: worker } = await import("../src/worker/index.js");
const SITE = "https://tooldrawer.app";
const ctx = { waitUntil() {}, passThroughOnException() {} };

test("www redirects page loads but serves preflights and MCP posts in place", async () => {
  const get = await worker.fetch(new Request("https://www.tooldrawer.app/voice?x=1"), {}, ctx);
  assert.equal(get.status, 308);
  assert.equal(get.headers.get("location"), SITE + "/voice?x=1");
  const head = await worker.fetch(new Request("https://www.tooldrawer.app/", { method: "HEAD" }), {}, ctx);
  assert.equal(head.status, 308);

  const preflight = await worker.fetch(new Request("https://www.tooldrawer.app/mcp", {
    method: "OPTIONS", headers: { origin: "https://client.example", "access-control-request-method": "POST" },
  }), {}, ctx);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  const post = await worker.fetch(new Request("https://www.tooldrawer.app/mcp", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), {}, ctx);
  assert.equal(post.status, 200);
  const body = await post.json();
  assert.ok(body.result.tools.length > 0);
  // Links in replies use the canonical host.
  assert.ok(!JSON.stringify(body).includes("www.tooldrawer.app"));
});

async function rpc(method, params, path = "/mcp") {
  const res = await worker.fetch(new Request(SITE + path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  }), {}, ctx);
  return res.json();
}

test("resources/read serves the current and earlier panel URIs only", async () => {
  const [{ uri }] = (await rpc("resources/list", {})).result.resources;
  const current = (await rpc("resources/read", { uri })).result.contents[0];
  assert.equal(current.uri, uri);
  for (const old of ["ui://tooldrawer/app-deadbeef.html", "ui://tooldrawer/app-old.html",
    "ui://pocketgpu/app.html", "ui://pocketgpu/app-1234abcd.html"]) {
    const [content] = (await rpc("resources/read", { uri: old })).result.contents;
    assert.equal(content.uri, old);
    assert.equal(content.text, current.text);
    assert.deepEqual(content._meta, current._meta);
  }
  for (const bad of ["ui://tooldrawer/secret", "ui://tooldrawer/app-x.html/../y", "ui://pocketgpu/anything.js",
    "ui://tooldrawer/claude-deadbeef.html", "ui://other/app.html", "ui://tooldrawer/app-" + "a".repeat(65) + ".html", 42, undefined]) {
    const reply = await rpc("resources/read", { uri: bad });
    assert.deepEqual(reply.error, { code: -32602, message: "Unknown resource." }, String(bad));
  }
  const focused = await rpc("resources/read", { uri: "ui://tooldrawer/app-deadbeef.html" }, "/mcp/claude");
  assert.deepEqual(focused.error, { code: -32602, message: "Unknown resource." });
});
