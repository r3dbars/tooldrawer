// Request-level guards in the Worker: which address answers, redirects or gets its own copy.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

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

const UNKNOWN = { code: -32602, message: "Unknown resource. Call resources/list for the current URI." };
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
    assert.deepEqual(reply.error, UNKNOWN, String(bad));
  }
  const focused = await rpc("resources/read", { uri: "ui://tooldrawer/app-deadbeef.html" }, "/mcp/claude");
  assert.deepEqual(focused.error, UNKNOWN);
});

test("a connector address with a slash at the end reaches the same server", async () => {
  const csp = async (path) => (await rpc("resources/list", {}, path)).result.resources[0]._meta.ui.csp;
  for (const path of ["/mcp", "/mcp/claude"]) {
    for (const method of ["initialize", "tools/list"]) assert.deepEqual(await rpc(method, {}, path + "/"), await rpc(method, {}, path), method);
    assert.deepEqual(await csp(path + "/"), await csp(path));
    const wrong = await worker.fetch(new Request(`${SITE}${path}/`), {}, ctx);
    assert.equal(wrong.status, 405);
    assert.equal(await wrong.text(), `Method Not Allowed (use POST ${path})`);
  }
  // Claude derives the panel's address from the connector address exactly as it was pasted.
  const [{ _meta }] = (await rpc("resources/list", {}, "/mcp/claude/")).result.resources;
  const hash = createHash("sha256").update(SITE + "/mcp/claude/").digest("hex").slice(0, 32);
  assert.equal(_meta.ui.domain, hash + ".claudemcpcontent.com");
  // Reporting reads the same address, so the calls count for the right server and stay marked as tests.
  const points = [];
  const env = { MCP_METRICS: "on", MCP_USAGE: { writeDataPoint: (point) => points.push(point) }, RELEASE_SHA: "abc" };
  await worker.fetch(new Request(SITE + "/mcp/claude/?td_probe=audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }), env, ctx);
  assert.deepEqual([points[0].indexes[0], points[0].blobs[8]], ["focused", "audit-abc"]);
});

test("a page kept for one address is never served at another", async () => {
  const canonical = async (url) => (await (await worker.fetch(new Request(url), {}, ctx)).text()).match(/<link rel="canonical" href="([^"]+)">/)?.[1];
  for (const path of ["/", "/docs", "/voice", "/local-subtitles"]) {
    for (const site of [SITE, "https://staging.example", SITE]) assert.equal(await canonical(site + path), site + path);
  }
});
