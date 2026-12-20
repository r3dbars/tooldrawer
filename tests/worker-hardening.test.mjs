// Request-level guards in the Worker: the www redirect, the public caption
// route's origin and rate limits, and which ui:// resources /mcp serves.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { youtubeRoute } from "../src/worker/youtube.js";

const { default: worker } = await import("../src/worker/index.js");
const SITE = "https://tooldrawer.app";
const ID = "abcDE123_-4";
const PANEL = "https://panel.example";
const ctx = { waitUntil() {}, passThroughOnException() {} };

function limiter(limit) {
  const seen = new Map();
  return { keys: [], async limit({ key }) {
    this.keys.push(key);
    seen.set(key, (seen.get(key) || 0) + 1);
    return { success: seen.get(key) <= limit };
  } };
}

// A caption server stub: every lookup succeeds with one cue.
const CAPTION_ENV = { CAPTION_ORIGIN: "https://captions.example", CAPTION_TOKEN: "a".repeat(64) };
let upstreamCalls = 0;
const upstream = async () => {
  upstreamCalls++;
  return Response.json({ title: "Example", language: "en", automatic: false, cues: [{ ms: 0, text: "Hello" }] });
};

function captionRequest(headers = {}) {
  return new Request(SITE + "/api/youtube/" + ID, { headers });
}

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

test("caption route allows the site, hosted panels and scripts, and refuses other browser origins", async () => {
  const env = { ...CAPTION_ENV, PANEL_ORIGINS: PANEL };
  const script = await youtubeRoute(ID, captionRequest(), env, undefined, upstream);
  assert.equal(script.status, 200);
  assert.equal(script.headers.get("access-control-allow-origin"), null);

  const site = await youtubeRoute(ID, captionRequest({ origin: SITE }), env, undefined, upstream);
  assert.equal(site.status, 200);
  assert.equal(site.headers.get("access-control-allow-origin"), null);

  for (const origin of [PANEL, "null", "https://grok.com", "sand-mcp-app://card"]) {
    const res = await youtubeRoute(ID, captionRequest({ origin }), env, undefined, upstream);
    assert.equal(res.status, 200, origin);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.equal(res.headers.get("vary"), "Origin");
    assert.equal((await res.json()).cues[0].text, "Hello");
  }

  const before = upstreamCalls;
  for (const origin of ["https://other.example", "http://panel.example", "https://panel.example.evil.example"]) {
    const res = await youtubeRoute(ID, captionRequest({ origin }), env, undefined, upstream);
    assert.equal(res.status, 403, origin);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.deepEqual(await res.json(), { error: "forbidden" });
  }
  assert.equal(upstreamCalls, before, "refused origins never reach upstream");
});

test("caption route shares one budget per connecting address", async () => {
  const YOUTUBE_LIMIT = limiter(2);
  const env = { ...CAPTION_ENV, PANEL_ORIGINS: PANEL, YOUTUBE_LIMIT };
  const from = (ip) => captionRequest({ origin: PANEL, "CF-Connecting-IP": ip });
  assert.equal((await youtubeRoute(ID, from("203.0.113.7"), env, undefined, upstream)).status, 200);
  assert.equal((await youtubeRoute(ID, from("203.0.113.7"), env, undefined, upstream)).status, 200);
  const before = upstreamCalls;
  const busy = await youtubeRoute(ID, from("203.0.113.7"), env, undefined, upstream);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), "60");
  assert.equal(busy.headers.get("access-control-allow-origin"), PANEL);
  assert.deepEqual(await busy.json(), { error: "busy" });
  assert.equal(upstreamCalls, before);
  assert.equal((await youtubeRoute(ID, from("198.51.100.4"), env, undefined, upstream)).status, 200);
  assert.deepEqual([...new Set(YOUTUBE_LIMIT.keys)], ["203.0.113.7", "198.51.100.4"]);

  // An invalid ID is refused before it spends budget.
  const invalid = await youtubeRoute("bad", from("192.0.2.1"), env, undefined, upstream);
  assert.equal(invalid.status, 400);
  assert.ok(!YOUTUBE_LIMIT.keys.includes("192.0.2.1"));
});

test("wrangler.toml binds the caption rate limit", () => {
  const config = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  const block = config.match(/\[\[ratelimits\]\]\s*name = "YOUTUBE_LIMIT"\s*namespace_id = "(\d+)"\s*simple = \{ limit = (\d+), period = (\d+) \}/);
  assert.ok(block, "YOUTUBE_LIMIT binding missing");
  const ids = [...config.matchAll(/namespace_id = "(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, "rate limit namespaces must differ");
  assert.ok(Number(block[2]) > 0 && Number(block[3]) === 60);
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
