import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { newQaRun } from "../src/telemetry/qa-run.js";
import { SITE_HTML_CSP } from "../src/worker/security-headers.js";

// Run the same Worker with and without beta assets in a single offline run.
async function loadWorker(beta) {
  const assets = beta ? {
    "/flux/delivery.js": { file: "/static/delivery.js", version: "abc123", type: "text/javascript" },
  } : {};
  const fixture = `export const STATIC_ASSETS = ${JSON.stringify(assets)}, SITE_TOOL_CHUNKS = { shared: [], studio: [], later: [] },
    DESIGN = { font: "/static/fonts/inter-000000000000.woff2", displayFont: "/static/fonts/inter-display-000000000000.woff2" },
    APP_BUILD = "test", ENGINE_PATH = "/engine", DIRECTORY_HASH = "test", DIRECTORY_HTML_JSON = "{}",
    UI_HTML_JSON = "{}", UI_HASH = "test", STANDALONE_HTML = "<body><!--TOOL_PRELOADS--></body>", VIDEO_LIBRARIES = {};`;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "./html.generated.js")
        return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(fixture) };
      return next(specifier, context);
    },
  });
  try {
    return (await import("../src/worker/index.js?assets=" + beta)).default;
  } finally {
    hook.deregister();
  }
}

test("a warm generator page stays behind its gate and has no public Markdown guide", async () => {
  const local = "http://127.0.0.1:60949", site = "https://example.com";
  for (const beta of [false, true]) {
    const worker = await loadWorker(beta);
    const origin = beta ? site : local;
    const env = beta ? { FLUX_BETA: "1" } : { FLUX_DEV: "1" };
    const relay = { "x-tooldrawer-flux": "local" };
    const get = (base, bindings, headers, method = "GET", path = "/generate-image") =>
      worker.fetch(new Request(base + path + "?td_probe=audit", {
        method, headers: { accept: "text/html", ...headers },
      }), bindings, { waitUntil() {} });
    const page = await get(origin, env, beta ? {} : relay);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Image Generator/);
    assert.equal(page.headers.get("content-security-policy"), SITE_HTML_CSP);
    assert.equal(page.headers.get("cross-origin-embedder-policy"), "require-corp");
    assert.equal(page.headers.get("x-robots-tag"), "noindex");
    assert.equal((await get(origin, env, relay, "GET", "/generate-image.md")).status, 404);
    const links = page.headers.get("link");
    assert.ok(links.includes(`<${origin}/generate-image>; rel="canonical"`));
    assert.match(links, /<\/tools\.json>; rel="service-desc"/);
    assert.doesNotMatch(links, /generate-image\.md/);
    assert.equal(page.headers.get("cache-control"), "no-store");
    const conditional = { "if-none-match": page.headers.get("etag") || "*" };
    for (const method of ["GET", "HEAD"]) {
      for (const [base, bindings, headers] of [
        [origin, {}, relay], [local, { FLUX_DEV: "1" }, {}], [site, { FLUX_DEV: "1" }, relay],
        [site, { FLUX_BETA: beta ? "0" : "1" }, relay],
      ]) {
        const denied = await get(base, bindings, { ...headers, ...conditional }, method);
        assert.equal(denied.status, 404);
        assert.equal(denied.headers.get("etag"), null);
        assert.doesNotMatch(await denied.text(), /Image Generator/);
      }
    }
  }
});

test("a stale tab cannot revalidate or read a cached beta asset after access closes", async () => {
  const worker = await loadWorker(true);
  const reads = [];
  const ASSETS = { fetch(request) {
    reads.push([request.url, request.headers.get("cookie"), request.headers.get("authorization")]);
    return new Response("synthetic script");
  } };
  const request = (flag, method, headers = {}) => worker.fetch(new Request(
    "https://example.com/flux/delivery.js?v=abc123&prompt=blue-canary", {
      method, headers: { cookie: "session=canary", authorization: "Bearer canary", ...headers },
    }), { FLUX_BETA: flag, ASSETS }, { waitUntil() {} });
  const warm = await request("1", "GET");
  assert.equal(await warm.text(), "synthetic script");
  const etag = warm.headers.get("etag");
  assert.ok(etag);
  for (const method of ["GET", "HEAD"]) {
    const headers = { "if-none-match": etag };
    assert.equal((await request("1", method, headers)).status, 304);
    for (const flag of [undefined, "0", true, "true"]) {
      for (const conditional of [{}, headers]) {
        const denied = await request(flag, method, conditional);
        assert.equal(denied.status, 404);
        assert.equal(denied.headers.get("etag"), null);
        assert.doesNotMatch(await denied.text(), /synthetic script|canary/);
      }
    }
  }
  assert.deepEqual(reads, [["https://example.com/static/delivery.js", null, null]]);
});

test("audit discovery keeps personal data out of links and metrics on both MCP endpoints", async () => {
  for (const [beta, enabled] of [[false, false], [true, true], [false, true]]) {
    const worker = await loadWorker(beta);
    for (const path of ["/mcp/", "/mcp/claude/"]) {
      const run = newQaRun(), points = [], jobs = [];
      const request = new Request("https://example.com" + path + "?prompt=blue-canary&file=canary.png", {
        method: "POST", headers: { "content-type": "application/json", "X-ToolDrawer-Probe": "audit",
          "X-ToolDrawer-QA-Run": run, "x-forwarded-host": "canary.example.com" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "find_tool", arguments: { query: "generate image" } } }),
      });
      const reply = await worker.fetch(request, Object.create({
        FLUX_BETA: enabled ? "1" : undefined, MCP_METRICS: "on",
        MCP_USAGE: { writeDataPoint: point => points.push(point) },
      }), { waitUntil: job => jobs.push(job) });
      const body = await reply.json();
      await Promise.all(jobs);
      assert.doesNotMatch(JSON.stringify([body, points]), /canary/);
      if (beta && path === "/mcp/") {
        assert.ok(body.result.structuredContent.note.endsWith("https://example.com/generate-image?td_probe=audit"));
      } else assert.doesNotMatch(JSON.stringify(body), /generate-image/);
      assert.equal(points.length, 1);
      assert.ok(points[0].blobs.includes("audit-local"));
      assert.ok(points[0].blobs.includes(run));
    }
  }
});
